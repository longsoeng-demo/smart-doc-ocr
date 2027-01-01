import { ConfirmDeleteDialog } from '@/components/confirm-delete-dialog';
import { DetectedInfoBar } from '@/components/detected-info-bar';
import { DocumentScanner } from '@/components/document-scanner';
import { type CapturedDocumentPayload, LiveCameraScanner } from '@/components/live-camera-scanner';
import { PwaInstallButton } from '@/components/pwa-install-button';
import { ShareLinkDialog } from '@/components/share-link-dialog';
import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import AppLayout from '@/layouts/app-layout';
import {
    autoSmartCrop,
    IMAGE_OUTPUT_PRESETS,
    loadImageElement,
    type EnhancementMode,
    type ImageOutputPreset,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import {
    type BreadcrumbItem,
    type DashboardStats,
    type DocumentScanItem,
    type DocumentScanPageItem,
    type FolderSummary,
    type OcrStatus,
} from '@/types';
import { Head, router } from '@inertiajs/react';
import {
    ArrowLeft,
    ArrowRight,
    Camera,
    Check,
    CheckSquare,
    Copy,
    Crop,
    Download,
    FileDown,
    FilePlus2,
    FileText,
    Folder,
    Image as ImageIcon,
    Languages,
    Layers,
    Link2,
    Loader2,
    Plus,
    RefreshCw,
    RotateCw,
    Save,
    Search,
    Share2,
    SlidersHorizontal,
    Square,
    Star,
    Tag,
    Trash2,
    Upload,
    X,
} from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';

interface DashboardProps {
    scans: DocumentScanItem[];
    filters: {
        search: string;
        folder: string;
        favorite: boolean;
        tag: string;
    };
    folders: FolderSummary[];
    favoritesCount: number;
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

function getFileExtensionFromUrl(url: string): 'jpg' | 'png' {
    return /\.png(\?|$)/i.test(url) ? 'png' : 'jpg';
}

function readCsrfToken(): string {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content;
    if (meta) return meta;
    const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
}

export default function Dashboard({
    scans,
    filters,
    folders,
    favoritesCount,
    stats,
    ocrStatus,
    activeScanId,
}: DashboardProps) {
    const searchInputId = useId();
    const titleInputId = useId();
    const folderInputId = useId();
    const tagInputId = useId();
    const textAreaId = useId();
    const reocrSelectId = useId();

    const addPageFileInputRef = useRef<HTMLInputElement>(null);
    const addPageNativeCamRef = useRef<HTMLInputElement>(null);

    const [selectedId, setSelectedId] = useState<number | null>(() => {
        if (activeScanId && scans.some((s) => s.id === activeScanId)) {
            return activeScanId;
        }
        return scans[0]?.id ?? null;
    });
    const [activePageIndex, setActivePageIndex] = useState<number>(0);
    const [outputPreset, setOutputPreset] = useState<ImageOutputPreset>('balanced');
    const [searchTerm, setSearchTerm] = useState(filters.search ?? '');
    const [viewMode, setViewMode] = useState<InspectorView>('cropped');
    const [copied, setCopied] = useState(false);
    const [statusMessage, setStatusMessage] = useState('');
    const [canShare, setCanShare] = useState(false);

    // Multi-select for combined PDF export
    const [selectPdfMode, setSelectPdfMode] = useState(false);
    const [selectedPdfIds, setSelectedPdfIds] = useState<number[]>([]);

    // Add page via camera / upload
    const [addPageCameraOpen, setAddPageCameraOpen] = useState(false);
    const [addingPage, setAddingPage] = useState(false);
    const [reorderingPages, setReorderingPages] = useState(false);

    // Share link dialog
    const [shareDialogOpen, setShareDialogOpen] = useState(false);

    useEffect(() => {
        setCanShare(typeof navigator !== 'undefined' && typeof navigator.share === 'function');
    }, []);

    const activeScan = useMemo(
        () => scans.find((scan) => scan.id === selectedId) ?? scans[0] ?? null,
        [scans, selectedId],
    );

    const activePages: DocumentScanPageItem[] = useMemo(() => activeScan?.pages ?? [], [activeScan]);
    const currentPage: DocumentScanPageItem | null = activePages[activePageIndex] ?? activePages[0] ?? null;

    // Editable document metadata & OCR text
    const [editTitle, setEditTitle] = useState(activeScan?.title ?? '');
    const [editFolder, setEditFolder] = useState(activeScan?.folder ?? '');
    const [editTags, setEditTags] = useState<string[]>(activeScan?.tags ?? []);
    const [newTagInput, setNewTagInput] = useState('');
    const [editText, setEditText] = useState(activeScan?.extracted_text ?? '');
    const [savingText, setSavingText] = useState(false);

    // Interactive fine-tune crop + OCR language re-run state
    const [draftCorners, setDraftCorners] = useState<QuadCorners>(
        currentPage?.crop_corners ?? activeScan?.crop_corners ?? FALLBACK_CORNERS,
    );
    const [draftEnhancement, setDraftEnhancement] = useState<EnhancementMode>(
        currentPage?.enhancement_mode ?? activeScan?.enhancement_mode ?? 'enhance',
    );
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
        setActivePageIndex(0);
    }, [activeScan?.id]);

    useEffect(() => {
        if (activePages.length > 0 && activePageIndex >= activePages.length) {
            setActivePageIndex(activePages.length - 1);
        }
    }, [activePages.length, activePageIndex]);

    useEffect(() => {
        if (!activeScan) return;
        setEditTitle(activeScan.title);
        setEditFolder(activeScan.folder ?? '');
        setEditTags(activeScan.tags ?? []);
        setNewTagInput('');
        setEditText(activeScan.extracted_text);
        setDraftLanguage(activeScan.ocr_language || ocrStatus.defaultLanguage || 'eng');
    }, [activeScan, ocrStatus.defaultLanguage]);

    useEffect(() => {
        if (!currentPage && !activeScan) return;
        setDraftCorners(currentPage?.crop_corners ?? activeScan?.crop_corners ?? FALLBACK_CORNERS);
        setDraftEnhancement(currentPage?.enhancement_mode ?? activeScan?.enhancement_mode ?? 'enhance');
        setDraftRotation(0);
    }, [currentPage, activeScan]);

    const applyFilters = (overrides: Partial<{ search: string; folder: string; favorite: boolean; tag: string }>) => {
        const next = {
            search: overrides.search !== undefined ? overrides.search : searchTerm.trim(),
            folder: overrides.folder !== undefined ? overrides.folder : filters.folder,
            favorite: overrides.favorite !== undefined ? overrides.favorite : filters.favorite,
            tag: overrides.tag !== undefined ? overrides.tag : filters.tag,
        };

        const params: Record<string, string> = {};
        if (next.search) params.search = next.search;
        if (next.folder) params.folder = next.folder;
        if (next.favorite) params.favorite = '1';
        if (next.tag) params.tag = next.tag;

        router.get(route('dashboard'), params, { preserveState: true, preserveScroll: true });
    };

    const handleSearchSubmit = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        applyFilters({ search: searchTerm.trim() });
    };

    const handleClearFilters = () => {
        setSearchTerm('');
        router.get(route('dashboard'), {}, { preserveState: true, preserveScroll: true });
    };

    const handleToggleFavorite = (scan: DocumentScanItem) => {
        router.post(
            route('documents.favorite', scan.id),
            {},
            {
                preserveScroll: true,
                onSuccess: () => {
                    setStatusMessage(scan.is_favorite ? 'Removed from favorites.' : 'Added to favorites.');
                },
            },
        );
    };

    const handleToggleSelectPdf = (scanId: number) => {
        setSelectedPdfIds((prev) =>
            prev.includes(scanId) ? prev.filter((id) => id !== scanId) : [...prev, scanId],
        );
    };

    const handleExportCombinedPdf = () => {
        if (selectedPdfIds.length === 0) return;

        const form = document.createElement('form');
        form.method = 'POST';
        form.action = route('documents.export-pdf');
        form.style.display = 'none';

        const csrfInput = document.createElement('input');
        csrfInput.type = 'hidden';
        csrfInput.name = '_token';
        csrfInput.value = readCsrfToken();
        form.appendChild(csrfInput);

        const titleInput = document.createElement('input');
        titleInput.type = 'hidden';
        titleInput.name = 'title';
        titleInput.value = `SmartDoc Bundle (${selectedPdfIds.length} docs)`;
        form.appendChild(titleInput);

        selectedPdfIds.forEach((id) => {
            const input = document.createElement('input');
            input.type = 'hidden';
            input.name = 'scan_ids[]';
            input.value = String(id);
            form.appendChild(input);
        });

        document.body.appendChild(form);
        form.submit();
        document.body.removeChild(form);
        setStatusMessage(`Exporting combined PDF for ${selectedPdfIds.length} documents.`);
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

    const handleAddTag = () => {
        const clean = newTagInput.trim().slice(0, 32);
        if (!clean) return;
        if (!editTags.includes(clean) && editTags.length < 12) {
            setEditTags((prev) => [...prev, clean]);
        }
        setNewTagInput('');
    };

    const handleRemoveTag = (tagToRemove: string) => {
        setEditTags((prev) => prev.filter((t) => t !== tagToRemove));
    };

    const handleSaveText = (e: React.FormEvent<HTMLFormElement>) => {
        e.preventDefault();
        if (!activeScan) return;
        setSavingText(true);
        router.patch(
            route('documents.update', activeScan.id),
            {
                title: editTitle,
                folder: editFolder.trim() || null,
                tags: editTags,
                extracted_text: editText,
            },
            {
                preserveScroll: true,
                onSuccess: () => {
                    setStatusMessage('Saved changes to document.');
                },
                onFinish: () => setSavingText(false),
            },
        );
    };

    const handleApplyRecrop = async () => {
        if (!activeScan) return;
        const sourceUrl = currentPage?.original_image_url ?? activeScan.original_image_url;
        setRecropping(true);
        try {
            const img = await loadImageElement(sourceUrl);
            const result = await warpAndEnhanceDocument(
                img,
                draftCorners,
                draftEnhancement,
                draftRotation,
                outputPreset,
            );
            const croppedFile = new File([result.blob], `recropped-document.${result.extension}`, {
                type: result.mimeType,
            });

            const formData = new FormData();
            formData.append('cropped_image', croppedFile);
            formData.append('crop_corners', JSON.stringify(draftCorners));
            formData.append('enhancement_mode', draftEnhancement);
            formData.append('ocr_language', draftLanguage);
            if (currentPage && currentPage.id > 0) {
                formData.append('page_id', String(currentPage.id));
            }

            router.post(route('documents.recrop', activeScan.id), formData, {
                forceFormData: true,
                preserveScroll: true,
                onSuccess: () => {
                    setViewMode('cropped');
                    setDraftRotation(0);
                    setStatusMessage('Re-cropped page and updated OCR text.');
                },
                onFinish: () => setRecropping(false),
            });
        } catch {
            setRecropping(false);
            setStatusMessage('Could not re-crop this page.');
        }
    };

    const handleSubmitNewPage = (
        originalFile: File,
        croppedBlob: Blob,
        corners: QuadCorners,
        mode: EnhancementMode,
        extension: 'jpg' | 'png',
        mimeType: 'image/jpeg' | 'image/png',
    ) => {
        if (!activeScan) return;
        setAddingPage(true);

        const croppedFile = new File([croppedBlob], `page-${activeScan.page_count + 1}.${extension}`, {
            type: mimeType,
        });
        const formData = new FormData();
        formData.append('original_image', originalFile);
        formData.append('cropped_image', croppedFile);
        formData.append('crop_corners', JSON.stringify(corners));
        formData.append('enhancement_mode', mode);
        formData.append('ocr_language', draftLanguage);

        const targetIndex = activeScan.page_count;

        router.post(route('documents.pages.store', activeScan.id), formData, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                setActivePageIndex(targetIndex);
                setViewMode('cropped');
                setStatusMessage('Added new page and extracted OCR text.');
            },
            onFinish: () => setAddingPage(false),
        });
    };

    const handleAddPageFromCamera = (payload: CapturedDocumentPayload) => {
        handleSubmitNewPage(
            payload.originalFile,
            payload.croppedBlob,
            payload.corners,
            payload.enhancementMode,
            payload.extension,
            payload.mimeType,
        );
    };

    const handleAddPageFromFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (!file || !activeScan) return;
        if (!file.type.startsWith('image/')) return;

        setAddingPage(true);
        try {
            const cropped = await autoSmartCrop(file, draftEnhancement, outputPreset);
            handleSubmitNewPage(
                file,
                cropped.blob,
                cropped.corners,
                draftEnhancement,
                cropped.extension,
                cropped.mimeType,
            );
        } catch {
            setAddingPage(false);
            setStatusMessage('Could not process uploaded page.');
        } finally {
            e.target.value = '';
        }
    };

    const handleMovePage = (index: number, direction: -1 | 1) => {
        if (!activeScan || activePages.length < 2) return;
        const targetIndex = index + direction;
        if (targetIndex < 0 || targetIndex >= activePages.length) return;

        const nextOrder = [...activePages];
        const [moved] = nextOrder.splice(index, 1);
        nextOrder.splice(targetIndex, 0, moved);

        setReorderingPages(true);
        router.patch(
            route('documents.pages.reorder', activeScan.id),
            { page_ids: nextOrder.map((p) => p.id) },
            {
                preserveScroll: true,
                onSuccess: () => {
                    setActivePageIndex(targetIndex);
                    setStatusMessage('Updated page order.');
                },
                onFinish: () => setReorderingPages(false),
            },
        );
    };

    const handleDeletePage = (page: DocumentScanPageItem) => {
        if (!activeScan || activePages.length <= 1 || page.id <= 0) return;
        setReorderingPages(true);
        router.delete(route('documents.pages.destroy', [activeScan.id, page.id]), {
            preserveScroll: true,
            onSuccess: () => {
                setActivePageIndex((idx) => Math.max(0, idx - 1));
                setStatusMessage(`Removed page ${page.page_number}.`);
            },
            onFinish: () => setReorderingPages(false),
        });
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
                setSelectedPdfIds((prev) => prev.filter((id) => id !== targetId));
                setStatusMessage('Scanned document deleted.');
            },
            onFinish: () => setDeleting(false),
        });
    };

    const metadataDirty = activeScan
        ? editTitle !== activeScan.title ||
          editText !== activeScan.extracted_text ||
          (editFolder.trim() || null) !== (activeScan.folder || null) ||
          JSON.stringify(editTags) !== JSON.stringify(activeScan.tags ?? [])
        : false;

    const hasActiveFilter = Boolean(filters.search || filters.folder || filters.favorite || filters.tag);
    const activeCroppedUrl = currentPage?.cropped_image_url ?? activeScan?.cropped_image_url ?? '';
    const activeOriginalUrl = currentPage?.original_image_url ?? activeScan?.original_image_url ?? '';
    const activeCroppedExt = getFileExtensionFromUrl(activeCroppedUrl);

    return (
        <AppLayout breadcrumbs={breadcrumbs}>
            <Head title="Document Scanner" />

            <div className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-5 overflow-x-clip p-3.5 sm:gap-6 sm:p-6">
                {/* Page Header + Compact Responsive Metrics + PWA Install */}
                <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-end sm:justify-between sm:gap-4">
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2.5">
                            <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">Smart Document Scanner</h1>
                            <PwaInstallButton />
                        </div>
                        <p className="text-muted-foreground mt-1 text-sm">
                            Automatic document cropping, multi-page PDF export, and Khmer / English OCR text extraction.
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

                {/* Instant Auto-Crop + Batch Upload + Compression Capture Bar */}
                <DocumentScanner
                    ocrStatus={ocrStatus}
                    folders={folders}
                    outputPreset={outputPreset}
                    onOutputPresetChange={setOutputPreset}
                    onScanComplete={(newScanId) => {
                        setViewMode('cropped');
                        if (newScanId) {
                            setSelectedId(newScanId);
                        }
                    }}
                />

                {/* Saved Scans Library + Document Inspector */}
                <div className="grid min-w-0 gap-5 lg:grid-cols-12 lg:gap-6">
                    {/* Left Column: Document History + Folders/Favorites + Multi-PDF Select */}
                    <section aria-labelledby="history-heading" className="flex min-w-0 flex-col gap-3 lg:col-span-4">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <h2 id="history-heading" className="text-sm font-semibold tracking-tight">
                                Scanned Documents ({scans.length})
                            </h2>

                            {scans.length > 0 && (
                                <Button
                                    type="button"
                                    variant={selectPdfMode ? 'secondary' : 'ghost'}
                                    size="sm"
                                    onClick={() => {
                                        setSelectPdfMode((v) => !v);
                                        setSelectedPdfIds([]);
                                    }}
                                    className="h-7 gap-1 px-2 text-xs"
                                >
                                    <FileDown className="size-3.5" aria-hidden="true" />
                                    {selectPdfMode ? 'Cancel PDF' : 'Combine PDF'}
                                </Button>
                            )}
                        </div>

                        {/* Combined PDF action banner */}
                        {selectPdfMode && (
                            <div className="bg-accent/60 border-primary/40 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs">
                                <span className="font-medium">
                                    {selectedPdfIds.length} selected for combined PDF
                                </span>
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={selectedPdfIds.length === 0}
                                    onClick={handleExportCombinedPdf}
                                    className="h-7 gap-1.5 px-2.5 text-xs"
                                >
                                    <FileDown className="size-3.5" aria-hidden="true" />
                                    Export PDF
                                </Button>
                            </div>
                        )}

                        {/* Quick Filter Pills: All, Favorites, Folders */}
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                onClick={() => applyFilters({ folder: '', favorite: false, tag: '' })}
                                className={`inline-flex min-h-7 items-center rounded-full border px-2.5 text-xs font-medium transition-colors ${
                                    !filters.folder && !filters.favorite && !filters.tag
                                        ? 'border-primary bg-primary text-primary-foreground'
                                        : 'border-border bg-card text-muted-foreground hover:text-foreground'
                                }`}
                            >
                                All
                            </button>

                            <button
                                type="button"
                                onClick={() => applyFilters({ favorite: !filters.favorite })}
                                className={`inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors ${
                                    filters.favorite
                                        ? 'border-amber-500 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                                        : 'border-border bg-card text-muted-foreground hover:text-foreground'
                                }`}
                            >
                                <Star
                                    className={`size-3 ${filters.favorite ? 'fill-amber-400 text-amber-500' : ''}`}
                                    aria-hidden="true"
                                />
                                Favorites{favoritesCount > 0 ? ` (${favoritesCount})` : ''}
                            </button>

                            {folders.map((folderItem) => {
                                const active = filters.folder === folderItem.name;
                                return (
                                    <button
                                        key={folderItem.name}
                                        type="button"
                                        onClick={() =>
                                            applyFilters({ folder: active ? '' : folderItem.name })
                                        }
                                        className={`inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium transition-colors ${
                                            active
                                                ? 'border-primary bg-accent text-foreground'
                                                : 'border-border bg-card text-muted-foreground hover:text-foreground'
                                        }`}
                                    >
                                        <Folder className="size-3 shrink-0" aria-hidden="true" />
                                        <span>{folderItem.name}</span>
                                        {folderItem.count > 0 && (
                                            <span className="opacity-70">({folderItem.count})</span>
                                        )}
                                    </button>
                                );
                            })}

                            {filters.tag && (
                                <button
                                    type="button"
                                    onClick={() => applyFilters({ tag: '' })}
                                    className="border-primary bg-accent text-foreground inline-flex min-h-7 items-center gap-1 rounded-full border px-2.5 text-xs font-medium"
                                >
                                    <Tag className="size-3" aria-hidden="true" />
                                    #{filters.tag}
                                    <X className="size-3" aria-hidden="true" />
                                </button>
                            )}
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
                                        placeholder="Search titles, folders, or OCR text…"
                                        className="pl-9 text-base sm:text-sm"
                                    />
                                </div>
                                <Button type="submit" variant="secondary" size="default" className="shrink-0">
                                    Find
                                </Button>
                                {hasActiveFilter && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="default"
                                        className="shrink-0"
                                        onClick={handleClearFilters}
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
                                    {hasActiveFilter ? 'No matching documents' : 'No scanned documents yet'}
                                </p>
                                <p className="text-muted-foreground mt-1 text-xs leading-relaxed">
                                    {hasActiveFilter
                                        ? 'Try clearing your folder, favorite, or search filter.'
                                        : 'Use Live Camera Scan, upload photos, or click "Try Sample Invoice" above to see automatic smart cropping and OCR in action.'}
                                </p>
                            </div>
                        ) : (
                            <ul className="flex max-h-[460px] min-w-0 flex-col gap-2 overflow-y-auto pr-0.5 lg:max-h-[680px]">
                                {scans.map((scan) => {
                                    const isSelected = activeScan?.id === scan.id;
                                    const isCheckedForPdf = selectedPdfIds.includes(scan.id);
                                    return (
                                        <li key={scan.id} className="min-w-0">
                                            <div
                                                className={`flex w-full min-w-0 items-center gap-2 rounded-xl border p-2.5 transition-colors ${
                                                    isSelected
                                                        ? 'border-primary bg-accent/60 shadow-xs'
                                                        : 'border-border bg-card hover:bg-muted/50'
                                                }`}
                                            >
                                                {selectPdfMode && (
                                                    <button
                                                        type="button"
                                                        onClick={() => handleToggleSelectPdf(scan.id)}
                                                        aria-label={`Select ${scan.title} for PDF`}
                                                        aria-pressed={isCheckedForPdf}
                                                        className="text-primary shrink-0 p-1"
                                                    >
                                                        {isCheckedForPdf ? (
                                                            <CheckSquare className="size-4" aria-hidden="true" />
                                                        ) : (
                                                            <Square
                                                                className="text-muted-foreground size-4"
                                                                aria-hidden="true"
                                                            />
                                                        )}
                                                    </button>
                                                )}

                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        if (selectPdfMode) {
                                                            handleToggleSelectPdf(scan.id);
                                                        } else {
                                                            setSelectedId(scan.id);
                                                            setViewMode('cropped');
                                                        }
                                                    }}
                                                    aria-current={isSelected ? 'true' : undefined}
                                                    className="flex min-w-0 flex-1 items-center gap-3 text-left"
                                                >
                                                    <div className="relative shrink-0">
                                                        <img
                                                            src={scan.cropped_image_url}
                                                            alt=""
                                                            width={44}
                                                            height={56}
                                                            loading="lazy"
                                                            className="border-border h-14 w-11 rounded-md border bg-white object-cover"
                                                        />
                                                        {scan.page_count > 1 && (
                                                            <span className="bg-primary text-primary-foreground absolute -right-1 -bottom-1 rounded px-1 text-[10px] font-semibold shadow-xs">
                                                                {scan.page_count}p
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="min-w-0 flex-1">
                                                        <div className="flex items-center gap-1.5">
                                                            <p className="truncate text-sm font-medium">{scan.title}</p>
                                                            {scan.is_shared && (
                                                                <Link2
                                                                    className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                                                                    aria-label="Shared via link"
                                                                />
                                                            )}
                                                        </div>
                                                        <p className="text-muted-foreground mt-0.5 line-clamp-1 text-xs break-words">
                                                            {scan.extracted_text || 'No text detected'}
                                                        </p>
                                                        <div className="text-muted-foreground mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                                                            {scan.folder && (
                                                                <span className="text-foreground/80 font-medium">
                                                                    {scan.folder}
                                                                </span>
                                                            )}
                                                            <span>
                                                                {scan.folder ? '· ' : ''}
                                                                {formatOcrLanguage(scan.ocr_language)}
                                                            </span>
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

                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleFavorite(scan)}
                                                    aria-label={
                                                        scan.is_favorite
                                                            ? `Remove ${scan.title} from favorites`
                                                            : `Pin ${scan.title} to favorites`
                                                    }
                                                    aria-pressed={scan.is_favorite}
                                                    className="text-muted-foreground hover:text-amber-500 shrink-0 rounded-md p-1.5 transition-colors"
                                                >
                                                    <Star
                                                        className={`size-4 ${
                                                            scan.is_favorite ? 'fill-amber-400 text-amber-500' : ''
                                                        }`}
                                                        aria-hidden="true"
                                                    />
                                                </button>
                                            </div>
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
                                    Once you capture or upload a document photo, you can add extra pages, export to PDF,
                                    organize with folders and tags, create temporary share links, and copy detected info.
                                </p>
                            </div>
                        ) : (
                            <div className="bg-card border-border flex min-w-0 flex-col gap-4 overflow-hidden rounded-xl border p-4 shadow-xs sm:gap-5 sm:p-6">
                                {/* Toolbar */}
                                <div className="flex min-w-0 flex-col gap-3 border-b pb-4">
                                    <div className="flex min-w-0 items-start justify-between gap-2">
                                        <div className="min-w-0 flex-1">
                                            <div className="flex items-center gap-2">
                                                <h2
                                                    id="inspector-heading"
                                                    className="truncate text-base font-semibold tracking-tight sm:text-lg"
                                                >
                                                    {activeScan.title}
                                                </h2>
                                                <button
                                                    type="button"
                                                    onClick={() => handleToggleFavorite(activeScan)}
                                                    aria-label={
                                                        activeScan.is_favorite
                                                            ? 'Remove from favorites'
                                                            : 'Add to favorites'
                                                    }
                                                    aria-pressed={activeScan.is_favorite}
                                                    className="text-muted-foreground hover:text-amber-500 shrink-0 rounded p-1"
                                                >
                                                    <Star
                                                        className={`size-4 ${
                                                            activeScan.is_favorite
                                                                ? 'fill-amber-400 text-amber-500'
                                                                : ''
                                                        }`}
                                                        aria-hidden="true"
                                                    />
                                                </button>
                                            </div>
                                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                                                <Badge variant="outline">
                                                    {formatOcrLanguage(activeScan.ocr_language)}
                                                </Badge>
                                                {activeScan.folder && (
                                                    <Badge variant="outline" className="gap-1">
                                                        <Folder className="size-3" aria-hidden="true" />
                                                        {activeScan.folder}
                                                    </Badge>
                                                )}
                                                {activeScan.page_count > 1 && (
                                                    <Badge variant="secondary" className="gap-1">
                                                        <Layers className="size-3" aria-hidden="true" />
                                                        {activeScan.page_count} pages
                                                    </Badge>
                                                )}
                                                {activeScan.cropped_file_size_human && (
                                                    <Badge variant="secondary">
                                                        {activeScan.cropped_file_size_human}
                                                    </Badge>
                                                )}
                                                <Badge variant="secondary">{activeScan.word_count} words</Badge>
                                                <Badge variant="secondary">{activeScan.char_count} chars</Badge>
                                                {activeScan.ocr_confidence !== null && (
                                                    <Badge variant="outline">
                                                        {activeScan.ocr_confidence}% confidence
                                                    </Badge>
                                                )}
                                                {activeScan.is_shared && (
                                                    <Badge
                                                        variant="outline"
                                                        className="gap-1 border-emerald-500/40 text-emerald-700 dark:text-emerald-300"
                                                    >
                                                        <Link2 className="size-3" aria-hidden="true" />
                                                        Shared
                                                    </Badge>
                                                )}
                                                {activeScan.processing_ms !== null && (
                                                    <span className="text-muted-foreground">
                                                        {activeScan.processing_ms} ms
                                                    </span>
                                                )}
                                            </div>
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

                                        <Button variant="default" size="sm" className="min-h-9 gap-1.5" asChild>
                                            <a href={route('documents.pdf', activeScan.id)}>
                                                <FileDown className="size-3.5" aria-hidden="true" />
                                                PDF
                                            </a>
                                        </Button>

                                        <Button
                                            type="button"
                                            variant={activeScan.is_shared ? 'secondary' : 'outline'}
                                            size="sm"
                                            className="min-h-9 gap-1.5"
                                            onClick={() => setShareDialogOpen(true)}
                                        >
                                            <Link2 className="size-3.5" aria-hidden="true" />
                                            {activeScan.is_shared ? 'Shared Link' : 'Share Link'}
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
                                                Share Text
                                            </Button>
                                        )}

                                        <Button variant="outline" size="sm" className="min-h-9 gap-1.5" asChild>
                                            <a href={route('documents.download', activeScan.id)}>
                                                <Download className="size-3.5" aria-hidden="true" />
                                                .TXT
                                            </a>
                                        </Button>

                                        <Button variant="outline" size="sm" className="min-h-9 gap-1.5" asChild>
                                            <a
                                                href={activeCroppedUrl}
                                                download={`${activeScan.title}-p${activePageIndex + 1}.${activeCroppedExt}`}
                                            >
                                                <ImageIcon className="size-3.5" aria-hidden="true" />
                                                {activeCroppedExt.toUpperCase()}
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

                                {/* Multi-Page Manager Bar (Add Page + Thumbnails + Reorder) */}
                                <div className="bg-muted/35 border-border min-w-0 space-y-2.5 rounded-lg border p-3">
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="inline-flex items-center gap-1.5 text-xs font-medium">
                                            <FilePlus2 className="text-primary size-3.5" aria-hidden="true" />
                                            Pages ({activePageIndex + 1} of {Math.max(1, activePages.length)})
                                        </span>

                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <input
                                                ref={addPageFileInputRef}
                                                type="file"
                                                accept="image/*"
                                                onChange={(e) => void handleAddPageFromFile(e)}
                                                className="sr-only"
                                                disabled={addingPage}
                                            />
                                            <input
                                                ref={addPageNativeCamRef}
                                                type="file"
                                                accept="image/*"
                                                capture="environment"
                                                onChange={(e) => void handleAddPageFromFile(e)}
                                                className="sr-only"
                                                disabled={addingPage}
                                            />
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                disabled={addingPage}
                                                onClick={() => setAddPageCameraOpen(true)}
                                                className="h-8 gap-1.5 px-2.5 text-xs"
                                            >
                                                {addingPage ? (
                                                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                                ) : (
                                                    <Camera className="size-3.5" aria-hidden="true" />
                                                )}
                                                Add Page (Camera)
                                            </Button>
                                            <Button
                                                type="button"
                                                variant="outline"
                                                size="sm"
                                                disabled={addingPage}
                                                onClick={() => addPageFileInputRef.current?.click()}
                                                className="h-8 gap-1.5 px-2.5 text-xs"
                                            >
                                                <Upload className="size-3.5" aria-hidden="true" />
                                                Add Page (Upload)
                                            </Button>
                                        </div>
                                    </div>

                                    {activePages.length > 1 && (
                                        <div className="flex items-center gap-2 overflow-x-auto pb-1">
                                            {activePages.map((page, idx) => {
                                                const isActivePage = idx === activePageIndex;
                                                return (
                                                    <div
                                                        key={page.id || idx}
                                                        className={`flex shrink-0 flex-col items-center gap-1 rounded-lg border p-1.5 transition-colors ${
                                                            isActivePage
                                                                ? 'border-primary bg-background shadow-xs'
                                                                : 'border-border bg-card/70'
                                                        }`}
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={() => setActivePageIndex(idx)}
                                                            className="relative block"
                                                            aria-label={`View page ${page.page_number}`}
                                                        >
                                                            <img
                                                                src={page.cropped_image_url}
                                                                alt={`Page ${page.page_number}`}
                                                                className="h-16 w-12 rounded border bg-white object-cover"
                                                            />
                                                            <span className="bg-background/90 text-foreground absolute bottom-0.5 left-0.5 rounded px-1 text-[10px] font-semibold">
                                                                {page.page_number}
                                                            </span>
                                                        </button>

                                                        <div className="flex items-center gap-0.5">
                                                            <button
                                                                type="button"
                                                                disabled={idx === 0 || reorderingPages}
                                                                onClick={() => handleMovePage(idx, -1)}
                                                                aria-label={`Move page ${page.page_number} earlier`}
                                                                className="text-muted-foreground hover:text-foreground rounded p-0.5 disabled:opacity-30"
                                                            >
                                                                <ArrowLeft className="size-3" aria-hidden="true" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                disabled={
                                                                    idx === activePages.length - 1 || reorderingPages
                                                                }
                                                                onClick={() => handleMovePage(idx, 1)}
                                                                aria-label={`Move page ${page.page_number} later`}
                                                                className="text-muted-foreground hover:text-foreground rounded p-0.5 disabled:opacity-30"
                                                            >
                                                                <ArrowRight className="size-3" aria-hidden="true" />
                                                            </button>
                                                            <button
                                                                type="button"
                                                                disabled={reorderingPages}
                                                                onClick={() => handleDeletePage(page)}
                                                                aria-label={`Remove page ${page.page_number}`}
                                                                className="text-destructive/80 hover:text-destructive rounded p-0.5 disabled:opacity-30"
                                                            >
                                                                <X className="size-3" aria-hidden="true" />
                                                            </button>
                                                        </div>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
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
                                                src={activeCroppedUrl}
                                                alt={`Smart-cropped version of ${activeScan.title}`}
                                                className="max-h-[420px] max-w-full w-auto rounded bg-white object-contain shadow-sm"
                                            />
                                            <figcaption className="text-muted-foreground mt-2 text-center text-xs">
                                                {activePages.length > 1 ? `Page ${activePageIndex + 1} · ` : ''}
                                                Perspective-cropped ({currentPage?.enhancement_mode ?? activeScan.enhancement_mode})
                                                {(currentPage?.cropped_file_size_human ?? activeScan.cropped_file_size_human)
                                                    ? ` · ${currentPage?.cropped_file_size_human ?? activeScan.cropped_file_size_human}`
                                                    : ''}
                                            </figcaption>
                                        </figure>
                                    )}

                                    {viewMode === 'edges' && (
                                        <figure className="min-w-0">
                                            <SmartCropOverlay
                                                imageUrl={activeOriginalUrl}
                                                alt={`Original photo of ${activeScan.title} with auto-detected document boundaries`}
                                                corners={currentPage?.crop_corners ?? activeScan.crop_corners ?? FALLBACK_CORNERS}
                                            />
                                            <figcaption className="text-muted-foreground mt-2 text-center text-xs">
                                                Auto-detected 4-point document corners on the original photo
                                                {(currentPage?.original_file_size_human ?? activeScan.original_file_size_human)
                                                    ? ` · ${currentPage?.original_file_size_human ?? activeScan.original_file_size_human}`
                                                    : ''}
                                            </figcaption>
                                        </figure>
                                    )}

                                    {viewMode === 'compare' && (
                                        <div className="grid min-w-0 gap-3 sm:grid-cols-2">
                                            <figure className="bg-muted/40 border-border flex min-w-0 flex-col items-center overflow-hidden rounded-lg border p-3">
                                                <img
                                                    src={activeOriginalUrl}
                                                    alt={`Original photo of ${activeScan.title}`}
                                                    className="max-h-[340px] max-w-full w-auto rounded object-contain"
                                                />
                                                <figcaption className="text-muted-foreground mt-2 text-xs font-medium">
                                                    Original Capture
                                                    {(currentPage?.original_file_size_human ?? activeScan.original_file_size_human)
                                                        ? ` (${currentPage?.original_file_size_human ?? activeScan.original_file_size_human})`
                                                        : ''}
                                                </figcaption>
                                            </figure>
                                            <figure className="bg-muted/40 border-border flex min-w-0 flex-col items-center overflow-hidden rounded-lg border p-3">
                                                <img
                                                    src={activeCroppedUrl}
                                                    alt={`Auto-cropped document for ${activeScan.title}`}
                                                    className="max-h-[340px] max-w-full w-auto rounded bg-white object-contain shadow-xs"
                                                />
                                                <figcaption className="text-primary mt-2 text-xs font-medium">
                                                    Auto Smart Crop
                                                    {(currentPage?.cropped_file_size_human ?? activeScan.cropped_file_size_human)
                                                        ? ` (${currentPage?.cropped_file_size_human ?? activeScan.cropped_file_size_human})`
                                                        : ''}
                                                </figcaption>
                                            </figure>
                                        </div>
                                    )}

                                    {viewMode === 'adjust' && (
                                        <div className="flex min-w-0 flex-col gap-3">
                                            <SmartCropOverlay
                                                imageUrl={activeOriginalUrl}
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
                                                    <span className="text-muted-foreground pl-1">
                                                        ({IMAGE_OUTPUT_PRESETS[outputPreset].label})
                                                    </span>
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

                                {/* Auto-Detected Actionable Info (Phones, Emails, Links, Totals, Dates) */}
                                <DetectedInfoBar text={editText} />

                                {/* Document Organization + Extracted OCR Content Editor */}
                                <form onSubmit={handleSaveText} className="flex min-w-0 flex-col gap-3.5 border-t pt-4">
                                    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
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
                                            <Label htmlFor={folderInputId}>Folder</Label>
                                            <Input
                                                id={folderInputId}
                                                name="folder"
                                                list="smartdoc-folder-options"
                                                value={editFolder}
                                                onChange={(e) => setEditFolder(e.target.value)}
                                                placeholder="Invoices, Receipts, ID Cards, Contracts…"
                                                maxLength={60}
                                                className="text-base sm:text-sm"
                                            />
                                            <datalist id="smartdoc-folder-options">
                                                {folders.map((f) => (
                                                    <option key={f.name} value={f.name} />
                                                ))}
                                            </datalist>
                                        </div>
                                    </div>

                                    {/* Tags Editor */}
                                    <div className="grid min-w-0 gap-1.5">
                                        <Label htmlFor={tagInputId}>Tags</Label>
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            {editTags.map((tag) => (
                                                <span
                                                    key={tag}
                                                    className="bg-secondary text-secondary-foreground inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-medium"
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() => applyFilters({ tag })}
                                                        className="hover:underline"
                                                        title={`Filter by #${tag}`}
                                                    >
                                                        #{tag}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        onClick={() => handleRemoveTag(tag)}
                                                        aria-label={`Remove tag ${tag}`}
                                                        className="text-muted-foreground hover:text-foreground rounded-full"
                                                    >
                                                        <X className="size-3" aria-hidden="true" />
                                                    </button>
                                                </span>
                                            ))}
                                            <div className="flex min-w-[160px] flex-1 items-center gap-1.5 sm:max-w-xs">
                                                <Input
                                                    id={tagInputId}
                                                    value={newTagInput}
                                                    onChange={(e) => setNewTagInput(e.target.value)}
                                                    onKeyDown={(e) => {
                                                        if (e.key === 'Enter' || e.key === ',') {
                                                            e.preventDefault();
                                                            handleAddTag();
                                                        }
                                                    }}
                                                    placeholder="Add tag + Enter"
                                                    maxLength={32}
                                                    className="h-8 text-base sm:text-xs"
                                                />
                                                <Button
                                                    type="button"
                                                    variant="outline"
                                                    size="sm"
                                                    onClick={handleAddTag}
                                                    disabled={!newTagInput.trim()}
                                                    className="h-8 shrink-0 gap-1 px-2 text-xs"
                                                >
                                                    <Plus className="size-3" aria-hidden="true" />
                                                    Add
                                                </Button>
                                            </div>
                                        </div>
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
                                            Edit title, folder, tags, or OCR text directly and save changes.
                                        </p>
                                        <Button
                                            type="submit"
                                            size="sm"
                                            disabled={!metadataDirty || savingText}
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

            {/* Live Camera for adding an extra page to the active document */}
            <LiveCameraScanner
                open={addPageCameraOpen}
                enhancement={draftEnhancement}
                outputPreset={outputPreset}
                confirmLabel="Add Page & Run OCR"
                onClose={() => setAddPageCameraOpen(false)}
                onConfirmCapture={handleAddPageFromCamera}
                onFallbackNativeCamera={() => addPageNativeCamRef.current?.click()}
            />

            {/* Temporary Share Link Dialog */}
            <ShareLinkDialog
                open={shareDialogOpen}
                scan={activeScan}
                onClose={() => setShareDialogOpen(false)}
            />

            {/* Delete Confirmation Dialog */}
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
