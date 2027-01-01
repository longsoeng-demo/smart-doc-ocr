import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { DocumentScanner } from '@/components/document-scanner';
import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AppLayout from '@/layouts/app-layout';
import {
    loadImageElement,
    type EnhancementMode,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import {
    type BreadcrumbItem,
    type DashboardStats,
    type DocumentScanItem,
    type OcrStatus,
} from '@/types';
import { Head, router } from '@inertiajs/react';
import {
    Check,
    Copy,
    Crop,
    Download,
    FileText,
    Image as ImageIcon,
    Languages,
    Loader2,
    RefreshCw,
    RotateCw,
    Save,
    Search,
    Share2,
    SlidersHorizontal,
    Trash2,
} from 'lucide-react';
import { useEffect, useId, useMemo, useState } from 'react';

interface DashboardProps {
    scans: DocumentScanItem[];
    filters: {
        search: string;
    };
    stats: DashboardStats;
    ocrStatus: OcrStatus;
    activeScanId?: number | null;
}

type InspectorView = 'cropped' | 'edges' | 'compare' | 'adjust';
type RotationAngle = 0 | 90 | 180 | 270;

const breadcrumbs: BreadcrumbItem[] = [
    {
        title: 'Document Scanner',
        href: '/dashboard',
    },
];

const FALLBACK_CORNERS: QuadCorners = [
    { x: 0.05, y: 0.05 },
    { x: 0.95, y: 0.05 },
    { x: 0.95, y: 0.95 },
    { x: 0.05, y: 0.95 },
];

function formatOcrLanguage(code: string): string {
    if (code === 'khm+eng' || code === 'eng+khm') return 'Khmer + English';
    if (code === 'khm') return 'Khmer (ខ្មែរ)';
    if (code === 'eng') return 'English';
    return code.toUpperCase();
}

export default function Dashboard({ scans, filters, stats, ocrStatus, activeScanId }: DashboardProps) {
    const searchInputId = useId();
    const titleInputId = useId();
    const textAreaId = useId();
    const reocrSelectId = useId();

    const [selectedId, setSelectedId] = useState<number | null>(() => {
        if (activeScanId && scans.some((s) => s.id === activeScanId)) {
            return activeScanId;
        }
        return scans[0]?.id ?? null;
    });
    const [searchTerm, setSearchTerm] = useState(filters.search ?? '');
    const [viewMode, setViewMode] = useState<InspectorView>('cropped');
    const [copied, setCopied] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [canShare, setCanShare] = useState(false);

    useEffect(() => {
        setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    }, []);

    // Editable text state for active scan
    const activeScan = useMemo(
        () => scans.find((scan) => scan.id === selectedId) ?? scans[0] ?? null,
        [scans, selectedId],
    );

    const [editTitle, setEditTitle] = useState(activeScan?.title ?? '');
    const [editText, setEditText] = useState(activeScan?.extracted_text ?? '');
    const [savingText, setSavingText] = useState(false);

    // Interactive fine-tune crop + OCR language re-run state
    const [draftCorners, setDraftCorners] = useState<QuadCorners>(activeScan?.crop_corners ?? FALLBACK_CORNERS);
    const [draftEnhancement, setDraftEnhancement] = useState<EnhancementMode>(activeScan?.enhancement_mode ?? 'enhance');
    const [draftRotation, setDraftRotation] = useState<RotationAngle>(0);
    const [draftLanguage, setDraftLanguage] = useState<string>(
        activeScan?.ocr_language || ocrStatus.defaultLanguage || 'eng',
    );
    const [recropping, setRecropping] = useState(false);
    const [rerunningOcr, setRerunningOcr] = useState(false);

    // Delete modal state
    const [deleteTarget, setDeleteTarget] = useState<DocumentScanItem | null>(null);
    const [deleting, setDeleting] = useState(false);

    useEffect(() => {
        if (activeScanId && scans.some((s) => s.id === activeScanId)) {
            setSelectedId(activeScanId);
        } else if (scans.length > 0 && !scans.some((s) => s.id === selectedId)) {
            setSelectedId(scans[0].id);
        } else if (scans.length === 0) {
            setSelectedId(null);
        }
    }, [activeScanId, scans, selectedId]);

    useEffect(() => {
        if (!activeScan) return;
        setEditTitle(activeScan.title);
        setEditText(activeScan.extracted_text);
        setDraftCorners(activeScan.crop_corners ?? FALLBACK_CORNERS);
        setDraftEnhancement(activeScan.enhancement_mode ?? 'enhance');
        setDraftRotation(0);
        setDraftLanguage(activeScan.ocr_language || ocrStatus.defaultLanguage || 'eng');
    }, [activeScan, ocrStatus.defaultLanguage]);

    const handleSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        router.get(
            route('dashboard'),
            searchTerm.trim() ? { search: searchTerm.trim() } : {},
            { preserveState: true, preserveScroll: true },
        );
    };

    const handleClearSearch = () => {
        setSearchTerm('');
        router.get(route('dashboard'), {}, { preserveState: true, preserveScroll: true });
    };

    const handleCopyText = async () => {
        if (!editText) return;
        try {
            await navigator.clipboard.writeText(editText);
            setCopied(true);
            setStatusMessage('Extracted OCR text copied to clipboard.');
            window.setTimeout(() => setCopied(false), 2000);
        } catch {
            setStatusMessage('Could not access clipboard.');
        }
    };

    const handleShareText = async () => {
        if (!editText || typeof navigator.share !== 'function') return;
        try {
            await navigator.share({
                title: editTitle || 'Scanned Document',
                text: editText,
            });
            setStatusMessage('Shared extracted text.');
        } catch {
            // User cancelled share sheet
        }
    };

    const handleSaveText = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!activeScan) return;
        setSavingText(true);
        router.patch(
            route('documents.update', activeScan.id),
            {
                title: editTitle,
                extracted_text: editText,
            },
            {
                preserveScroll: true,
                onSuccess: () => {
                    setStatusMessage('Saved edits to document.');
                },
                onFinish: () => setSavingText(false),
            },
        );
    };

    const handleApplyRecrop = async () => {
        if (!activeScan) return;
        setRecropping(true);
        try {
            const img = await loadImageElement(activeScan.original_image_url);
            const result = await warpAndEnhanceDocument(img, draftCorners, draftEnhancement, draftRotation);
            const croppedFile = new File([result.blob], 'recropped-document.png', { type: 'image/png' });

            const formData = new FormData();
            formData.append('cropped_image', croppedFile);
            formData.append('crop_corners', JSON.stringify(draftCorners));
            formData.append('enhancement_mode', draftEnhancement);
            formData.append('ocr_language', draftLanguage);

            router.post(route('documents.recrop', activeScan.id), formData, {
                forceFormData: true,
                preserveScroll: true,
                onSuccess: () => {
                    setViewMode('cropped');
                    setDraftRotation(0);
                    setStatusMessage('Re-cropped document and updated OCR text.');
                },
                onFinish: () => setRecropping(false),
            });
        } catch {
            setRecropping(false);
            setStatusMessage('Could not re-crop this document.');
        }
    };

    const handleReRunOcr = () => {
        if (!activeScan) return;
        setRerunningOcr(true);
        router.post(
            route('documents.reocr', activeScan.id),
            { ocr_language: draftLanguage },
            {
                preserveScroll: true,
                onSuccess: () => {
                    setStatusMessage(`Re-extracted OCR text using ${formatOcrLanguage(draftLanguage)}.`);
                },
                onFinish: () => setRerunningOcr(false),
            },
        );
    };

    const handleConfirmDelete = () => {
        if (!deleteTarget) return;
        const targetId = deleteTarget.id;
        setDeleting(true);
        router.delete(route('documents.destroy', targetId), {
            preserveScroll: true,
            onSuccess: () => {
                setDeleteTarget(null);
                setStatusMessage('Scanned document deleted.');
            },
            onFinish: () => setDeleting(false),
        });
    };

    const textDirty = activeScan ? editTitle !== activeScan.title || editText !== activeScan.extracted_text : false;

    return (
        <AppLayout breadcrumbs={breadcrumbs}>
            <Head title="Document Scanner" />

            <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-5 overflow-x-clip p-3.5 sm:gap-6 sm:p-6">
                {/* Page Header + Compact Responsive Metrics */}
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
                    <div className="min-w-0">
                        <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Smart Document Scanner</h1>
                        <p className="text-muted-foreground mt-1 text-sm">
                            Automatic document cropping, perspective straightening, and Khmer / English OCR text extraction.
                        </p>
                    </div>

                    <dl className="grid w-full grid-cols-3 gap-2 text-sm sm:flex sm:w-auto sm:flex-wrap sm:items-center sm:gap-3">
                        <div className="bg-card border-border min-w-0 rounded-lg border px-3 py-2 sm:px-3.5">
                            <dt className="text-muted-foreground truncate text-xs">Scans</dt>
                            <dd className="font-semibold tabular-nums">{stats.totalScans}</dd>
                        </div>
                        <div className="bg-card border-border min-w-0 rounded-lg border px-3 py-2 sm:px-3.5">
                            <dt className="text-muted-foreground truncate text-xs">Words Read</dt>
                            <dd className="font-semibold tabular-nums">{stats.totalWords.toLocaleString()}</dd>
                        </div>
                        <div className="bg-card border-border min-w-0 rounded-lg border px-3 py-2 sm:px-3.5">
                            <dt className="text-muted-foreground truncate text-xs">Accuracy</dt>
                            <dd className="font-semibold tabular-nums">
                                {stats.avgConfidence !== null ? `${stats.avgConfidence}%` : '—'}
                            </dd>
                        </div>
                    </dl>
                </div>

                {/* Live status announcer for screen readers */}
                <div aria-live="polite" className="sr-only">
                    {statusMessage}
                </div>

                {/* Instant Auto-Crop + OCR Capture Bar */}
                <DocumentScanner ocrStatus={ocrStatus} onScanComplete={() => setViewMode('cropped')} />

                {/* Saved Scans Library + Document Inspector */}
                <div className="grid min-w-0 gap-5 lg:grid-cols-12 lg:gap-6">
                    {/* Left Column: Document History */}
                    <section aria-labelledby="history-heading" className="flex min-w-0 flex-col gap-3 lg:col-span-4">
                        <div className="flex items-center justify-between">
                            <h2 id="history-heading" className="text-sm font-semibold tracking-tight">
                                Scanned Documents ({scans.length})
                            </h2>
                        </div>

                        <search className="min-w-0">
                            <form onSubmit={handleSearchSubmit} className="flex min-w-0 gap-2">
                                <div className="relative min-w-0 flex-1">
                                    <label htmlFor={searchInputId} className="sr-only">
                                        Search scanned documents
                                    </label>
                                    <Search
                                        className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
                                        aria-hidden="true"
                                    />
                                    <Input
                                        id={searchInputId}
                                        type="search"
                                        value={searchTerm}
                                        onChange={(e) => setSearchTerm(e.target.value)}
                                        placeholder="Search titles or OCR text…"
                                        className="pl-9 text-base sm:text-sm"
                                    />
                                </div>
                                <Button type="submit" variant="secondary" size="default" className="shrink-0">
                                    Find
                                </Button>
                                {filters.search && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="default"
                                        className="shrink-0"
                                        onClick={handleClearSearch}
                                    >
                                        Clear
                                    </Button>
                                )}
                            </form>
                        </search>

                        {scans.length === 0 ? (
                            <div className="bg-card border-border rounded-xl border p-6 text-center sm:p-8">
                                <FileText className="text-muted-foreground/60 mx-auto size-8" aria-hidden="true" />
                                <p className="mt-3 text-sm font-medium">
                                    {filters.search ? 'No matching documents' : 'No scanned documents yet'}
                                </p>
                                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                                    {filters.search
                                        ? 'Try a different keyword or clear the search filter.'
                                        : 'Use Live Camera Scan, upload a photo, or click "Try Sample Invoice" above to see automatic smart cropping and OCR in action.'}
                                </p>
                            </div>
                        ) : (
                            <ul className="flex max-h-[420px] min-w-0 flex-col gap-2 overflow-y-auto pr-0.5 lg:max-h-[640px]">
                                {scans.map((scan) => {
                                    const isSelected = activeScan?.id === scan.id;
                                    return (
                                        <li key={scan.id} className="min-w-0">
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setSelectedId(scan.id);
                                                    setViewMode('cropped');
                                                }}
                                                aria-current={isSelected ? 'true' : undefined}
                                                className={`flex w-full min-w-0 items-center gap-3 rounded-xl border p-2.5 text-left transition-colors ${
                                                    isSelected
                                                        ? 'border-primary bg-accent/60 shadow-xs'
                                                        : 'border-border bg-card hover:bg-muted/50'
                                                }`}
                                            >
                                                <img
                                                    src={scan.cropped_image_url}
                                                    alt=""
                                                    width={44}
                                                    height={56}
                                                    loading="lazy"
                                                    className="border-border h-14 w-11 shrink-0 rounded-md border bg-white object-cover"
                                                />
                                                <div className="min-w-0 flex-1">
                                                    <p className="truncate text-sm font-medium">{scan.title}</p>
                                                    <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs break-words">
                                                        {scan.extracted_text || 'No text detected'}
                                                    </p>
                                                    <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                                                        <span>{formatOcrLanguage(scan.ocr_language)}</span>
                                                        {scan.cropped_file_size_human && (
                                                            <span>· {scan.cropped_file_size_human}</span>
                                                        )}
                                                        <span>· {scan.word_count} words</span>
                                                        {scan.ocr_confidence !== null && (
                                                            <span>· {scan.ocr_confidence}%</span>
                                                        )}
                                                    </div>
                                                </div>
                                            </button>
                                        </li>
                                    );
                                })}
                            </ul>
                        )}
                    </section>

                    {/* Right Column: Active Scan Inspector & OCR Editor */}
                    <section aria-labelledby="inspector-heading" className="min-w-0 lg:col-span-8">
                        {!activeScan ? (
                            <div className="bg-card border-border flex min-h-[360px] flex-col items-center justify-center rounded-xl border p-6 text-center sm:min-h-[420px] sm:p-8">
                                <Crop className="text-muted-foreground/50 size-10" aria-hidden="true" />
                                <h2 id="inspector-heading" className="mt-4 text-base font-semibold">
                                    Ready to scan your first document
                                </h2>
                                <p className="text-muted-foreground mt-1 max-w-md text-sm">
                                    Once you capture or upload a document photo, you can inspect the auto-cropped result, compare before &amp; after, fine-tune corners if needed, and copy or share the extracted OCR text.
                                </p>
                            </div>
                        ) : (
                            <div className="bg-card border-border flex min-w-0 flex-col gap-4 overflow-hidden rounded-xl border p-4 shadow-xs sm:gap-5 sm:p-6">
                                {/* Toolbar */}
                                <div className="flex min-w-0 flex-col gap-3 border-b pb-4 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                                    <div className="min-w-0">
                                        <h2
                                            id="inspector-heading"
                                            className="truncate text-base font-semibold tracking-tight sm:text-lg"
                                        >
                                            {activeScan.title}
                                        </h2>
                                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                                            <Badge variant="outline">{formatOcrLanguage(activeScan.ocr_language)}</Badge>
                                            {activeScan.cropped_file_size_human && (
                                                <Badge variant="secondary">{activeScan.cropped_file_size_human}</Badge>
                                            )}
                                            <Badge variant="secondary">{activeScan.word_count} words</Badge>
                                            <Badge variant="secondary">{activeScan.char_count} chars</Badge>
                                            {activeScan.ocr_confidence !== null && (
                                                <Badge variant="outline">
                                                    {activeScan.ocr_confidence}% confidence
                                                </Badge>
                                            )}
                                            {activeScan.processing_ms !== null && (
                                                <span className="text-muted-foreground">
                                                    {activeScan.processing_ms} ms
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                                        <Button
                                            type="button"
                                            variant="outline"
                                            size="sm"
                                            className="min-h-9 gap-1.5"
                                            onClick={() => void handleCopyText()}
                                            disabled={!editText}
                                        >
                                            {copied ? (
                                                <Check className="size-3.5 text-emerald-600" aria-hidden="true" />
                                            ) : (
                                                <Copy className="size-3.5" aria-hidden="true" />
                                            )}
                                            {copied ? 'Copied' : 'Copy'}
                                        </Button>

                                        {canShare && (
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                className="min-h-9 gap-1.5"
                                                onClick={() => void handleShareText()}
                                                disabled={!editText}
                                            >
                                                <Share2 className="size-3.5" aria-hidden="true" />
                                                Share
                                            </Button>
                                        )}

                                        <Button variant="outline" size="sm" className="min-h-9 gap-1.5" asChild>
                                            <a href={route('documents.download', activeScan.id)}>
                                                <Download className="size-3.5" aria-hidden="true" />
                                                .TXT
                                            </a>
                                        </Button>

                                        <Button variant="outline" size="sm" className="min-h-9 gap-1.5" asChild>
                                            <a href={activeScan.cropped_image_url} download={`${activeScan.title}.png`}>
                                                <ImageIcon className="size-3.5" aria-hidden="true" />
                                                PNG
                                            </a>
                                        </Button>

                                        <Button
                                            type="button"
                                            variant="ghost"
                                            size="sm"
                                            className="text-destructive hover:text-destructive min-h-9 gap-1.5"
                                            onClick={() => setDeleteTarget(activeScan)}
                                            aria-label={`Delete ${activeScan.title}`}
                                        >
                                            <Trash2 className="size-3.5" aria-hidden="true" />
                                            Delete
                                        </Button>
                                    </div>
                                </div>

                                {/* Visual View Switcher (fits cleanly on 1 row at 360px+ with zero clipping) */}
                                <div className="min-w-0">
                                    <div
                                        role="tablist"
                                        aria-label="Document visual view"
                                        className="bg-muted grid w-full grid-cols-4 gap-1 rounded-lg p-1 sm:inline-flex sm:w-auto"
                                    >
                                        {(
                                            [
                                                ['cropped', 'Cropped'],
                                                ['edges', 'Edges'],
                                                ['compare', 'Compare'],
                                                ['adjust', 'Fine-Tune'],
                                            ] as Array<[InspectorView, string]>
                                        ).map(([key, label]) => (
                                            <button
                                                key={key}
                                                type="button"
                                                role="tab"
                                                aria-selected={viewMode === key}
                                                onClick={() => setViewMode(key)}
                                                className={`min-h-8 truncate rounded-md px-1.5 py-1.5 text-center text-[11px] font-medium transition-colors sm:px-3 sm:text-xs ${
                                                    viewMode === key
                                                        ? 'bg-background text-foreground shadow-xs'
                                                        : 'text-muted-foreground hover:text-foreground'
                                                }`}
                                            >
                                                {label}
                                            </button>
                                        ))}
                                    </div>
                                </div>

                                {/* Image Preview Area */}
                                <div className="min-w-0">
                                    {viewMode === 'cropped' && (
                                        <figure className="bg-muted/40 border-border flex flex-col items-center overflow-hidden rounded-lg border p-3">
                                            <img
                                                src={activeScan.cropped_image_url}
                                                alt={`Smart-cropped version of ${activeScan.title}`}
                                                className="max-h-[420px] max-w-full w-auto rounded bg-white object-contain shadow-sm"
                                            />
                                            <figcaption className="text-muted-foreground mt-2 text-center text-xs">
                                                Automatically perspective-cropped &amp; enhanced ({activeScan.enhancement_mode})
                                                {activeScan.cropped_file_size_human
                                                    ? ` · ${activeScan.cropped_file_size_human}`
                                                    : ''}
                                            </figcaption>
                                        </figure>
                                    )}

                                    {viewMode === 'edges' && (
                                        <figure className="min-w-0">
                                            <SmartCropOverlay
                                                imageUrl={activeScan.original_image_url}
                                                alt={`Original photo of ${activeScan.title} with auto-detected document boundaries`}
                                                corners={activeScan.crop_corners ?? FALLBACK_CORNERS}
                                            />
                                            <figcaption className="text-muted-foreground mt-2 text-center text-xs">
                                                Auto-detected 4-point document corners on the original photo
                                                {activeScan.original_file_size_human
                                                    ? ` · ${activeScan.original_file_size_human}`
                                                    : ''}
                                            </figcaption>
                                        </figure>
                                    )}

                                    {viewMode === 'compare' && (
                                        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                                            <figure className="bg-muted/40 border-border flex min-w-0 flex-col items-center overflow-hidden rounded-lg border p-3">
                                                <img
                                                    src={activeScan.original_image_url}
                                                    alt={`Original photo of ${activeScan.title}`}
                                                    className="max-h-[340px] max-w-full w-auto rounded object-contain"
                                                />
                                                <figcaption className="text-muted-foreground mt-2 text-xs font-medium">
                                                    Original Capture
                                                    {activeScan.original_file_size_human
                                                        ? ` (${activeScan.original_file_size_human})`
                                                        : ''}
                                                </figcaption>
                                            </figure>
                                            <figure className="bg-muted/40 border-border flex min-w-0 flex-col items-center overflow-hidden rounded-lg border p-3">
                                                <img
                                                    src={activeScan.cropped_image_url}
                                                    alt={`Auto-cropped document for ${activeScan.title}`}
                                                    className="max-h-[340px] max-w-full w-auto rounded bg-white object-contain shadow-xs"
                                                />
                                                <figcaption className="text-primary mt-2 text-xs font-medium">
                                                    Auto Smart Crop
                                                    {activeScan.cropped_file_size_human
                                                        ? ` (${activeScan.cropped_file_size_human})`
                                                        : ''}
                                                </figcaption>
                                            </figure>
                                        </div>
                                    )}

                                    {viewMode === 'adjust' && (
                                        <div className="flex min-w-0 flex-col gap-3">
                                            <SmartCropOverlay
                                                imageUrl={activeScan.original_image_url}
                                                alt={`Adjust crop corners for ${activeScan.title}`}
                                                corners={draftCorners}
                                                editable
                                                onChange={setDraftCorners}
                                            />
                                            <div className="bg-muted/50 border-border flex flex-col gap-3 rounded-lg border p-3 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between">
                                                <div className="flex flex-wrap items-center gap-3 text-xs">
                                                    <span className="text-muted-foreground inline-flex items-center gap-1.5 font-medium">
                                                        <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                                                        Filter:
                                                    </span>
                                                    {(
                                                        [
                                                            ['enhance', 'Enhance'],
                                                            ['original', 'Original'],
                                                            ['bw', 'B&W'],
                                                        ] as Array<[EnhancementMode, string]>
                                                    ).map(([mode, label]) => (
                                                        <label key={mode} className="inline-flex cursor-pointer items-center gap-1.5">
                                                            <input
                                                                type="radio"
                                                                name="recrop_mode"
                                                                value={mode}
                                                                checked={draftEnhancement === mode}
                                                                onChange={() => setDraftEnhancement(mode)}
                                                            />
                                                            <span>{label}</span>
                                                        </label>
                                                    ))}
                                                </div>

                                                <div className="flex flex-wrap items-center gap-2">
                                                    <Button
                                                        type="button"
                                                        variant="outline"
                                                        size="sm"
                                                        onClick={() =>
                                                            setDraftRotation(
                                                                (r) => (((r + 90) % 360) as RotationAngle),
                                                            )
                                                        }
                                                        disabled={recropping}
                                                        className="min-h-9 gap-1.5"
                                                    >
                                                        <RotateCw className="size-3.5" aria-hidden="true" />
                                                        Rotate{draftRotation > 0 ? ` (${draftRotation}°)` : ''}
                                                    </Button>

                                                    <Button
                                                        type="button"
                                                        size="sm"
                                                        onClick={() => void handleApplyRecrop()}
                                                        disabled={recropping}
                                                        className="min-h-9 flex-1 gap-1.5 sm:flex-none"
                                                    >
                                                        {recropping ? (
                                                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                                        ) : (
                                                            <Crop className="size-3.5" aria-hidden="true" />
                                                        )}
                                                        {recropping ? 'Applying…' : 'Apply & Re-run OCR'}
                                                    </Button>
                                                </div>
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Quick OCR Language Switcher & Re-run */}
                                <div className="bg-muted/40 border-border flex min-w-0 flex-col gap-2.5 rounded-lg border p-3 sm:flex-row sm:items-center sm:justify-between">
                                    <div className="flex min-w-0 flex-1 items-center gap-2">
                                        <Languages className="text-muted-foreground size-4 shrink-0" aria-hidden="true" />
                                        <label htmlFor={reocrSelectId} className="shrink-0 text-xs font-medium">
                                            OCR:
                                        </label>
                                        <select
                                            id={reocrSelectId}
                                            value={draftLanguage}
                                            onChange={(e) => setDraftLanguage(e.target.value)}
                                            disabled={rerunningOcr}
                                            className="border-input bg-background text-foreground min-w-0 flex-1 truncate rounded-md border px-2.5 py-1.5 text-sm sm:max-w-xs sm:text-xs"
                                        >
                                            {ocrStatus.languageOptions.map((opt) => (
                                                <option key={opt.code} value={opt.code} disabled={!opt.available}>
                                                    {opt.label} ({opt.native}){!opt.available ? ' — not installed' : ''}
                                                </option>
                                            ))}
                                        </select>
                                    </div>

                                    <Button
                                        type="button"
                                        variant="secondary"
                                        size="sm"
                                        onClick={handleReRunOcr}
                                        disabled={rerunningOcr}
                                        className="min-h-9 w-full shrink-0 gap-1.5 text-xs sm:w-auto"
                                    >
                                        {rerunningOcr ? (
                                            <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                        ) : (
                                            <RefreshCw className="size-3.5" aria-hidden="true" />
                                        )}
                                        {rerunningOcr ? 'Extracting…' : 'Re-run OCR'}
                                    </Button>
                                </div>

                                {/* Extracted OCR Content Editor */}
                                <form onSubmit={handleSaveText} className="flex min-w-0 flex-col gap-3 border-t pt-4">
                                    <div className="grid min-w-0 gap-1.5">
                                        <Label htmlFor={titleInputId}>Document Title</Label>
                                        <Input
                                            id={titleInputId}
                                            name="title"
                                            value={editTitle}
                                            onChange={(e) => setEditTitle(e.target.value)}
                                            required
                                            maxLength={120}
                                            className="text-base sm:text-sm"
                                        />
                                    </div>

                                    <div className="grid min-w-0 gap-1.5">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                            <Label htmlFor={textAreaId}>Extracted OCR Text</Label>
                                            {statusMessage && (
                                                <span className="text-primary text-xs font-medium">{statusMessage}</span>
                                            )}
                                        </div>
                                        <textarea
                                            id={textAreaId}
                                            name="extracted_text"
                                            rows={10}
                                            value={editText}
                                            onChange={(e) => setEditText(e.target.value)}
                                            placeholder="OCR extracted content will appear here…"
                                            className="border-input bg-background text-foreground placeholder:text-muted-foreground min-h-44 w-full min-w-0 resize-y rounded-lg border p-3 font-mono text-base leading-relaxed shadow-2xs sm:text-sm"
                                        />
                                    </div>

                                    <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                                        <p className="text-muted-foreground text-xs">
                                            Edit any OCR text directly and save changes to your library.
                                        </p>
                                        <Button
                                            type="submit"
                                            size="sm"
                                            disabled={!textDirty || savingText}
                                            className="min-h-10 w-full gap-1.5 sm:min-h-9 sm:w-auto"
                                        >
                                            {savingText ? (
                                                <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                            ) : (
                                                <Save className="size-3.5" aria-hidden="true" />
                                            )}
                                            {savingText ? 'Saving…' : 'Save Changes'}
                                        </Button>
                                    </div>
                                </form>
                            </div>
                        )}
                    </section>
                </div>
            </div>

            <ConfirmDeleteDialog
                open={deleteTarget !== null}
                documentTitle={deleteTarget?.title ?? ''}
                deleting={deleting}
                onCancel={() => setDeleteTarget(null)}
                onConfirm={handleConfirmDelete}
            />
        </AppLayout>
    );
}
