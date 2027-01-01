import { type CapturedDocumentPayload, LiveCameraScanner } from '@/components/live-camera-scanner';
import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
    autoSmartCrop,
    createSampleDocumentFile,
    detectDocumentCorners,
    formatBytes,
    IMAGE_OUTPUT_PRESETS,
    loadImageElement,
    type EnhancementMode,
    type ImageOutputPreset,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import { type FolderSummary, type OcrStatus } from '@/types';
import { router } from '@inertiajs/react';
import {
    Camera,
    Check,
    CheckCircle2,
    FileStack,
    FileText,
    Folder,
    Gauge,
    Languages,
    Layers,
    Loader2,
    ScanLine,
    Sparkles,
    Upload,
    X,
    XCircle,
} from 'lucide-react';
import { useId, useRef, useState } from 'react';

interface DocumentScannerProps {
    ocrStatus: OcrStatus;
    folders: FolderSummary[];
    outputPreset: ImageOutputPreset;
    onOutputPresetChange: (preset: ImageOutputPreset) => void;
    onScanComplete?: (newScanId?: number) => void;
}

type PipelineStage = 'idle' | 'cropping' | 'reviewing' | 'uploading' | 'batch_ready' | 'batch_running';

interface PendingUploadReview {
    originalFile: File;
    originalDataUrl: string;
    corners: QuadCorners;
    croppedDataUrl: string;
    croppedBlob: Blob;
    mimeType: 'image/jpeg' | 'image/png';
    extension: 'jpg' | 'png';
    detected: boolean;
}

interface BatchItem {
    id: string;
    file: File;
    status: 'queued' | 'cropping' | 'uploading' | 'done' | 'error';
    sizeLabel?: string;
    error?: string;
}

const ENHANCEMENT_OPTIONS: Array<{ value: EnhancementMode; label: string; hint: string }> = [
    { value: 'enhance', label: 'Enhance', hint: 'Clean paper + crisp ink' },
    { value: 'original', label: 'Original', hint: 'Natural perspective crop' },
    { value: 'bw', label: 'B&W', hint: 'Best for faded receipts' },
];

const OUTPUT_PRESET_LIST = Object.values(IMAGE_OUTPUT_PRESETS);

function readCsrfToken(): string {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="csrf-token"]')?.content;
    if (meta) return meta;
    const match = document.cookie.match(/(?:^|;\s*)XSRF-TOKEN=([^;]+)/);
    return match ? decodeURIComponent(match[1]) : '';
}

export function DocumentScanner({
    ocrStatus,
    folders,
    outputPreset,
    onOutputPresetChange,
    onScanComplete,
}: DocumentScannerProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const cameraInputRef = useRef<HTMLInputElement>(null);
    const batchCancelRef = useRef<boolean>(false);

    const fileInputId = useId();
    const cameraInputId = useId();
    const reviewToggleId = useId();
    const folderSelectId = useId();
    const batchTitleId = useId();

    const [enhancement, setEnhancement] = useState<EnhancementMode>('enhance');
    const [language, setLanguage] = useState<string>(ocrStatus.defaultLanguage || 'eng');
    const [selectedFolder, setSelectedFolder] = useState<string>('');
    const [reviewUploads, setReviewUploads] = useState<boolean>(true);
    const [liveCameraOpen, setLiveCameraOpen] = useState<boolean>(false);
    const [stage, setStage] = useState<PipelineStage>('idle');
    const [isDragging, setIsDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [previewCroppedUrl, setPreviewCroppedUrl] = useState<string | null>(null);
    const [detectedNotice, setDetectedNotice] = useState<string | null>(null);
    const [pendingReview, setPendingReview] = useState<PendingUploadReview | null>(null);
    const [refreshingReview, setRefreshingReview] = useState(false);

    // Batch upload state
    const [batchItems, setBatchItems] = useState<BatchItem[]>([]);
    const [combineBatchAsMultiPage, setCombineBatchAsMultiPage] = useState<boolean>(false);
    const [batchTitle, setBatchTitle] = useState<string>('');

    const submitToOcrBackend = (
        originalFile: File,
        croppedBlob: Blob,
        croppedDataUrl: string,
        corners: QuadCorners,
        detected: boolean,
        modeOverride?: EnhancementMode,
        extension: 'jpg' | 'png' = IMAGE_OUTPUT_PRESETS[outputPreset].extension,
        mimeType: 'image/jpeg' | 'image/png' = IMAGE_OUTPUT_PRESETS[outputPreset].mimeType,
    ) => {
        const appliedMode = modeOverride ?? enhancement;
        setError(null);
        setPendingReview(null);
        setPreviewCroppedUrl(croppedDataUrl);
        setDetectedNotice(
            detected
                ? `Document cropped (${formatBytes(croppedBlob.size)}). Extracting text with OCR…`
                : `Running OCR on document (${formatBytes(croppedBlob.size)})…`,
        );
        setStage('uploading');

        const croppedFile = new File([croppedBlob], `cropped-document.${extension}`, { type: mimeType });
        const formData = new FormData();
        formData.append('original_image', originalFile);
        formData.append('cropped_image', croppedFile);
        formData.append('crop_corners', JSON.stringify(corners));
        formData.append('enhancement_mode', appliedMode);
        formData.append('ocr_language', language);
        if (selectedFolder) {
            formData.append('folder', selectedFolder);
        }

        router.post(route('documents.store'), formData, {
            forceFormData: true,
            preserveScroll: true,
            onSuccess: () => {
                setStage('idle');
                setPreviewCroppedUrl(null);
                setDetectedNotice(null);
                onScanComplete?.();
            },
            onError: (errors) => {
                setStage('idle');
                const firstErr = Object.values(errors)[0];
                setError(typeof firstErr === 'string' ? firstErr : 'Failed to save document scan.');
            },
        });
    };

    const processImageFile = async (file: File, forceReview = false) => {
        if (!file.type.startsWith('image/')) {
            setError('Please select a valid image file (JPG, PNG, or WebP).');
            return;
        }

        setError(null);
        setDetectedNotice(null);
        setStage('cropping');

        try {
            if (forceReview || reviewUploads) {
                const originalDataUrl = await new Promise<string>((resolve, reject) => {
                    const reader = new FileReader();
                    reader.onload = () => resolve(String(reader.result));
                    reader.onerror = () => reject(new Error('Could not read file.'));
                    reader.readAsDataURL(file);
                });
                const img = await loadImageElement(originalDataUrl);
                const det = detectDocumentCorners(img, 420);
                const warped = await warpAndEnhanceDocument(img, det.corners, enhancement, 0, outputPreset);

                setPendingReview({
                    originalFile: file,
                    originalDataUrl,
                    corners: det.corners,
                    croppedDataUrl: warped.dataUrl,
                    croppedBlob: warped.blob,
                    mimeType: warped.mimeType,
                    extension: warped.extension,
                    detected: det.detected,
                });
                setStage('reviewing');
                return;
            }

            const cropResult = await autoSmartCrop(file, enhancement, outputPreset);
            submitToOcrBackend(
                file,
                cropResult.blob,
                cropResult.dataUrl,
                cropResult.corners,
                cropResult.detected,
                enhancement,
                cropResult.extension,
                cropResult.mimeType,
            );
        } catch (err) {
            setStage('idle');
            setError(err instanceof Error ? err.message : 'Unable to auto-crop this image.');
        } finally {
            if (fileInputRef.current) fileInputRef.current.value = '';
            if (cameraInputRef.current) cameraInputRef.current.value = '';
        }
    };

    const queueFiles = (files: FileList | File[], forceReview = false) => {
        const imageFiles = Array.from(files).filter((f) => f.type.startsWith('image/'));
        if (imageFiles.length === 0) {
            setError('Please select valid image files (JPG, PNG, or WebP).');
            return;
        }

        if (imageFiles.length === 1) {
            void processImageFile(imageFiles[0], forceReview);
            return;
        }

        setError(null);
        setPendingReview(null);
        setBatchItems(
            imageFiles.map((file, idx) => ({
                id: `${Date.now()}-${idx}-${file.name}`,
                file,
                status: 'queued',
            })),
        );
        setBatchTitle('');
        setStage('batch_ready');

        if (fileInputRef.current) fileInputRef.current.value = '';
        if (cameraInputRef.current) cameraInputRef.current.value = '';
    };

    const handleStartBatch = async () => {
        if (batchItems.length === 0) return;

        batchCancelRef.current = false;
        setError(null);
        setStage('batch_running');

        const csrfToken = readCsrfToken();
        let combinedScanId: number | null = null;
        let lastCreatedId: number | undefined;

        for (let idx = 0; idx < batchItems.length; idx++) {
            if (batchCancelRef.current) break;

            const item = batchItems[idx];
            setBatchItems((prev) =>
                prev.map((it) => (it.id === item.id ? { ...it, status: 'cropping', error: undefined } : it)),
            );

            try {
                const cropped = await autoSmartCrop(item.file, enhancement, outputPreset);
                const sizeLabel = formatBytes(cropped.blob.size);

                setBatchItems((prev) =>
                    prev.map((it) => (it.id === item.id ? { ...it, status: 'uploading', sizeLabel } : it)),
                );

                const croppedFile = new File([cropped.blob], `cropped-page-${idx + 1}.${cropped.extension}`, {
                    type: cropped.mimeType,
                });

                const formData = new FormData();
                formData.append('original_image', item.file);
                formData.append('cropped_image', croppedFile);
                formData.append('crop_corners', JSON.stringify(cropped.corners));
                formData.append('enhancement_mode', enhancement);
                formData.append('ocr_language', language);

                let endpoint = route('documents.store');
                if (combineBatchAsMultiPage && combinedScanId !== null) {
                    endpoint = route('documents.pages.store', combinedScanId);
                } else {
                    if (selectedFolder) {
                        formData.append('folder', selectedFolder);
                    }
                    if (combineBatchAsMultiPage && batchTitle.trim()) {
                        formData.append('title', batchTitle.trim());
                    }
                }

                const res = await fetch(endpoint, {
                    method: 'POST',
                    headers: {
                        Accept: 'application/json',
                        'X-Requested-With': 'XMLHttpRequest',
                        'X-CSRF-TOKEN': csrfToken,
                    },
                    credentials: 'same-origin',
                    body: formData,
                });

                if (!res.ok) {
                    const errBody = await res.json().catch(() => ({}));
                    const message =
                        typeof errBody?.message === 'string' ? errBody.message : `Upload failed (${res.status})`;
                    throw new Error(message);
                }

                const data = (await res.json()) as { scan?: { id?: number } };
                if (data.scan?.id) {
                    lastCreatedId = data.scan.id;
                    if (combineBatchAsMultiPage && combinedScanId === null) {
                        combinedScanId = data.scan.id;
                    }
                }

                setBatchItems((prev) =>
                    prev.map((it) => (it.id === item.id ? { ...it, status: 'done', sizeLabel } : it)),
                );
            } catch (err) {
                const msg = err instanceof Error ? err.message : 'Failed';
                setBatchItems((prev) =>
                    prev.map((it) => (it.id === item.id ? { ...it, status: 'error', error: msg } : it)),
                );
            }
        }

        setStage('idle');
        setBatchItems([]);
        setBatchTitle('');

        router.reload({
            only: ['scans', 'stats', 'folders', 'favoritesCount'],
            onSuccess: () => {
                onScanComplete?.(combinedScanId ?? lastCreatedId);
            },
        });
    };

    const handleLiveCaptureConfirm = (payload: CapturedDocumentPayload) => {
        setEnhancement(payload.enhancementMode);
        submitToOcrBackend(
            payload.originalFile,
            payload.croppedBlob,
            payload.croppedDataUrl,
            payload.corners,
            payload.detected,
            payload.enhancementMode,
            payload.extension,
            payload.mimeType,
        );
    };

    const handleRefreshPendingReview = async (
        cornersOverride?: QuadCorners,
        modeOverride?: EnhancementMode,
        presetOverride?: ImageOutputPreset,
    ) => {
        if (!pendingReview) return;
        const targetCorners = cornersOverride ?? pendingReview.corners;
        const targetMode = modeOverride ?? enhancement;
        const targetPreset = presetOverride ?? outputPreset;
        setRefreshingReview(true);
        try {
            const img = await loadImageElement(pendingReview.originalDataUrl);
            const warped = await warpAndEnhanceDocument(img, targetCorners, targetMode, 0, targetPreset);
            setPendingReview((prev) =>
                prev
                    ? {
                          ...prev,
                          corners: targetCorners,
                          croppedDataUrl: warped.dataUrl,
                          croppedBlob: warped.blob,
                          mimeType: warped.mimeType,
                          extension: warped.extension,
                      }
                    : null,
            );
        } finally {
            setRefreshingReview(false);
        }
    };

    const handleConfirmPendingReview = async () => {
        if (!pendingReview) return;
        setRefreshingReview(true);
        try {
            const img = await loadImageElement(pendingReview.originalDataUrl);
            const warped = await warpAndEnhanceDocument(img, pendingReview.corners, enhancement, 0, outputPreset);
            submitToOcrBackend(
                pendingReview.originalFile,
                warped.blob,
                warped.dataUrl,
                pendingReview.corners,
                pendingReview.detected,
                enhancement,
                warped.extension,
                warped.mimeType,
            );
        } catch {
            setStage('idle');
            setError('Failed to apply crop.');
        } finally {
            setRefreshingReview(false);
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, forceReview = false) => {
        if (e.target.files && e.target.files.length > 0) {
            queueFiles(e.target.files, forceReview);
        }
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDragging(false);
        if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
            queueFiles(e.dataTransfer.files, false);
        }
    };

    const handleRunSample = async () => {
        try {
            const sampleFile = await createSampleDocumentFile();
            await processImageFile(sampleFile, false);
        } catch {
            setError('Could not generate the sample document.');
        }
    };

    const busy = stage === 'cropping' || stage === 'uploading' || stage === 'batch_running';
    const completedBatchCount = batchItems.filter((i) => i.status === 'done' || i.status === 'error').length;

    return (
        <section
            aria-labelledby="scanner-heading"
            className="bg-card border-border min-w-0 overflow-hidden rounded-xl border p-4 shadow-xs sm:p-6"
        >
            <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="min-w-0">
                    <h2 id="scanner-heading" className="text-base font-semibold tracking-tight">
                        Live Smart Crop &amp; OCR
                    </h2>
                    <p className="text-muted-foreground mt-0.5 text-sm">
                        Open the live camera for real-time edge detection, or upload one or multiple Khmer / English photos.
                    </p>
                </div>

                {/* Optional default folder selector */}
                <div className="flex items-center gap-2">
                    <Folder className="text-muted-foreground size-3.5 shrink-0" aria-hidden="true" />
                    <label htmlFor={folderSelectId} className="sr-only">
                        Save to folder
                    </label>
                    <select
                        id={folderSelectId}
                        value={selectedFolder}
                        onChange={(e) => setSelectedFolder(e.target.value)}
                        disabled={busy}
                        className="border-input bg-background text-foreground rounded-md border px-2.5 py-1.5 text-xs"
                    >
                        <option value="">No folder</option>
                        {folders.map((f) => (
                            <option key={f.name} value={f.name}>
                                {f.name}
                            </option>
                        ))}
                    </select>
                </div>
            </div>

            {!ocrStatus.available && (
                <div
                    role="alert"
                    className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-sm break-words text-amber-800 dark:text-amber-300"
                >
                    Tesseract OCR binary was not detected on this host. Smart auto-crop still runs, and you can install{' '}
                    <code className="font-mono text-xs break-all">tesseract-ocr</code> for server-side text extraction.
                </div>
            )}

            {/* OCR Language Selector (Khmer + English, Khmer, English) */}
            <fieldset className="mt-4 min-w-0">
                <legend className="text-muted-foreground mb-2 inline-flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
                    <Languages className="size-3.5" aria-hidden="true" />
                    OCR Language
                </legend>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                    {ocrStatus.languageOptions.map((opt) => {
                        const checked = language === opt.code;
                        const disabled = busy || !opt.available;
                        return (
                            <label
                                key={opt.code}
                                className={`flex min-w-0 items-center gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors ${
                                    disabled
                                        ? 'border-border bg-muted/40 text-muted-foreground cursor-not-allowed opacity-60'
                                        : checked
                                          ? 'border-primary bg-accent/60 text-foreground cursor-pointer'
                                          : 'border-border bg-background hover:bg-muted/50 cursor-pointer'
                                }`}
                            >
                                <input
                                    type="radio"
                                    name="ocr_language"
                                    value={opt.code}
                                    checked={checked}
                                    onChange={() => setLanguage(opt.code)}
                                    disabled={disabled}
                                    className="size-4 shrink-0"
                                />
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-sm font-medium leading-tight">{opt.label}</span>
                                    <span className="text-muted-foreground block truncate text-xs">
                                        {opt.available ? opt.native : 'Install tesseract-ocr-khm'}
                                    </span>
                                </span>
                            </label>
                        );
                    })}
                </div>
                {ocrStatus.available && !ocrStatus.khmerInstalled && (
                    <p className="text-muted-foreground mt-1.5 text-xs break-words">
                        Khmer pack not installed on this server yet — run{' '}
                        <code className="bg-muted rounded px-1 py-0.5 font-mono text-[11px] break-all">
                            sudo apt-get install -y tesseract-ocr-khm
                        </code>{' '}
                        to enable Khmer &amp; Khmer+English OCR.
                    </p>
                )}
            </fieldset>

            {/* Hidden inputs for gallery upload (single or batch multiple) and native camera fallback */}
            <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept="image/*"
                multiple
                onChange={(e) => handleFileChange(e, false)}
                className="sr-only"
                disabled={busy}
            />
            <input
                ref={cameraInputRef}
                id={cameraInputId}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={(e) => handleFileChange(e, true)}
                className="sr-only"
                disabled={busy}
            />

            {/* Batch Upload Queue Stage */}
            {(stage === 'batch_ready' || stage === 'batch_running') && batchItems.length > 0 ? (
                <div className="bg-muted/30 border-border mt-4 min-w-0 space-y-3.5 rounded-xl border p-3.5 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-2">
                            <FileStack className="text-primary size-4 shrink-0" aria-hidden="true" />
                            <h3 className="truncate text-sm font-semibold">
                                Batch Upload ({batchItems.length} images)
                            </h3>
                        </div>
                        {stage === 'batch_ready' ? (
                            <Button
                                type="button"
                                variant="ghost"
                                size="sm"
                                onClick={() => {
                                    setBatchItems([]);
                                    setStage('idle');
                                }}
                            >
                                <X className="mr-1 size-3.5" aria-hidden="true" />
                                Cancel
                            </Button>
                        ) : (
                            <Button
                                type="button"
                                variant="outline"
                                size="sm"
                                onClick={() => {
                                    batchCancelRef.current = true;
                                }}
                            >
                                Stop Remaining
                            </Button>
                        )}
                    </div>

                    {stage === 'batch_ready' && (
                        <div className="bg-background border-border space-y-3 rounded-lg border p-3">
                            <div className="grid gap-2 sm:grid-cols-2">
                                <label
                                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                                        !combineBatchAsMultiPage
                                            ? 'border-primary bg-accent/60'
                                            : 'border-border hover:bg-muted/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="batch_mode"
                                        checked={!combineBatchAsMultiPage}
                                        onChange={() => setCombineBatchAsMultiPage(false)}
                                        className="mt-0.5 size-4 shrink-0"
                                    />
                                    <span>
                                        <span className="block font-medium">Save as separate documents</span>
                                        <span className="text-muted-foreground block">
                                            Each image becomes its own scan
                                        </span>
                                    </span>
                                </label>
                                <label
                                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 text-xs transition-colors ${
                                        combineBatchAsMultiPage
                                            ? 'border-primary bg-accent/60'
                                            : 'border-border hover:bg-muted/40'
                                    }`}
                                >
                                    <input
                                        type="radio"
                                        name="batch_mode"
                                        checked={combineBatchAsMultiPage}
                                        onChange={() => setCombineBatchAsMultiPage(true)}
                                        className="mt-0.5 size-4 shrink-0"
                                    />
                                    <span>
                                        <span className="inline-flex items-center gap-1 font-medium">
                                            <Layers className="size-3.5" aria-hidden="true" />
                                            Combine into 1 multi-page document
                                        </span>
                                        <span className="text-muted-foreground block">
                                            Great for contracts, IDs &amp; multi-page PDF
                                        </span>
                                    </span>
                                </label>
                            </div>

                            {combineBatchAsMultiPage && (
                                <div className="grid gap-1">
                                    <label htmlFor={batchTitleId} className="text-muted-foreground text-xs font-medium">
                                        Combined Document Title (optional)
                                    </label>
                                    <Input
                                        id={batchTitleId}
                                        value={batchTitle}
                                        onChange={(e) => setBatchTitle(e.target.value)}
                                        placeholder="e.g. Rental Contract (4 pages)"
                                        maxLength={120}
                                        className="text-base sm:text-sm"
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    {stage === 'batch_running' && (
                        <div className="space-y-1.5" aria-live="polite">
                            <div className="flex items-center justify-between text-xs">
                                <span className="font-medium">
                                    Processing {Math.min(completedBatchCount + 1, batchItems.length)} of{' '}
                                    {batchItems.length}…
                                </span>
                                <span className="text-muted-foreground tabular-nums">
                                    {Math.round((completedBatchCount / batchItems.length) * 100)}%
                                </span>
                            </div>
                            <progress
                                value={completedBatchCount}
                                max={batchItems.length}
                                className="h-2 w-full overflow-hidden rounded-full"
                                aria-label="Batch scan progress"
                            />
                        </div>
                    )}

                    <ul className="divide-border bg-background border-border max-h-52 divide-y overflow-y-auto rounded-lg border text-xs">
                        {batchItems.map((item, idx) => (
                            <li key={item.id} className="flex min-w-0 items-center justify-between gap-2 px-3 py-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="text-muted-foreground w-5 shrink-0 tabular-nums">
                                        {idx + 1}.
                                    </span>
                                    <span className="truncate font-medium">{item.file.name}</span>
                                    <span className="text-muted-foreground shrink-0">
                                        ({item.sizeLabel ?? formatBytes(item.file.size)})
                                    </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5">
                                    {item.status === 'queued' && (
                                        <span className="text-muted-foreground">Queued</span>
                                    )}
                                    {(item.status === 'cropping' || item.status === 'uploading') && (
                                        <span className="text-primary inline-flex items-center gap-1">
                                            <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                                            {item.status === 'cropping' ? 'Cropping…' : 'OCR…'}
                                        </span>
                                    )}
                                    {item.status === 'done' && (
                                        <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                                            <CheckCircle2 className="size-3.5" aria-hidden="true" />
                                            Done
                                        </span>
                                    )}
                                    {item.status === 'error' && (
                                        <span
                                            className="text-destructive inline-flex items-center gap-1"
                                            title={item.error}
                                        >
                                            <XCircle className="size-3.5" aria-hidden="true" />
                                            Failed
                                        </span>
                                    )}
                                    {stage === 'batch_ready' && (
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setBatchItems((prev) => {
                                                    const next = prev.filter((x) => x.id !== item.id);
                                                    if (next.length === 0) setStage('idle');
                                                    return next;
                                                })
                                            }
                                            aria-label={`Remove ${item.file.name}`}
                                            className="text-muted-foreground hover:text-foreground rounded p-0.5"
                                        >
                                            <X className="size-3.5" aria-hidden="true" />
                                        </button>
                                    )}
                                </div>
                            </li>
                        ))}
                    </ul>

                    {stage === 'batch_ready' && (
                        <div className="flex justify-end">
                            <Button
                                type="button"
                                onClick={() => void handleStartBatch()}
                                className="min-h-11 w-full gap-2 px-5 sm:w-auto"
                            >
                                <Check className="size-4" aria-hidden="true" />
                                {combineBatchAsMultiPage
                                    ? `Combine & Scan ${batchItems.length} Pages`
                                    : `Start Batch Scan (${batchItems.length} Images)`}
                            </Button>
                        </div>
                    )}
                </div>
            ) : stage === 'reviewing' && pendingReview ? (
                /* Pre-OCR Interactive Review State (Single Upload) */
                <div className="bg-muted/30 border-border mt-4 min-w-0 space-y-4 rounded-xl border p-3.5 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                            <h3 className="text-sm font-semibold">
                                Fine-Tune Crop &amp; Preview{' '}
                                <span className="text-muted-foreground font-normal">
                                    ({formatBytes(pendingReview.croppedBlob.size)})
                                </span>
                            </h3>
                            <p className="text-muted-foreground text-xs">
                                Drag any green corner to adjust — the cropped preview updates automatically.
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            onClick={() => {
                                setPendingReview(null);
                                setStage('idle');
                            }}
                        >
                            <X className="mr-1 size-3.5" aria-hidden="true" />
                            Cancel
                        </Button>
                    </div>

                    <div className="grid min-w-0 gap-4 md:grid-cols-2">
                        <div className="min-w-0 space-y-2">
                            <SmartCropOverlay
                                imageUrl={pendingReview.originalDataUrl}
                                alt="Adjust crop corners before OCR"
                                corners={pendingReview.corners}
                                editable
                                onChange={(corners) =>
                                    setPendingReview((prev) => (prev ? { ...prev, corners } : null))
                                }
                                onCommit={(corners) => void handleRefreshPendingReview(corners)}
                            />
                        </div>

                        <div className="bg-background border-border relative flex min-w-0 flex-col items-center justify-center overflow-hidden rounded-lg border p-3">
                            {refreshingReview && (
                                <span className="bg-background/90 text-primary absolute top-2 right-2 inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs">
                                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                                    Updating…
                                </span>
                            )}
                            <img
                                src={pendingReview.croppedDataUrl}
                                alt="Preview of straightened document"
                                className="max-h-[380px] max-w-full w-auto rounded bg-white object-contain shadow-xs"
                            />
                        </div>
                    </div>

                    <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => {
                                setPendingReview(null);
                                setStage('idle');
                                setLiveCameraOpen(true);
                            }}
                            disabled={refreshingReview}
                            className="min-h-11 w-full gap-2 sm:w-auto"
                        >
                            <Camera className="size-4" aria-hidden="true" />
                            Take Another Photo
                        </Button>

                        <Button
                            type="button"
                            onClick={() => void handleConfirmPendingReview()}
                            disabled={refreshingReview}
                            className="min-h-11 w-full gap-2 px-5 sm:w-auto"
                        >
                            {refreshingReview ? (
                                <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                            ) : (
                                <Check className="size-4" aria-hidden="true" />
                            )}
                            Confirm Crop &amp; Extract OCR
                        </Button>
                    </div>
                </div>
            ) : (
                <div
                    onDragOver={(e) => {
                        e.preventDefault();
                        if (!busy) setIsDragging(true);
                    }}
                    onDragLeave={() => setIsDragging(false)}
                    onDrop={handleDrop}
                    className={`mt-4 flex min-w-0 flex-col items-center justify-center rounded-xl border-2 border-dashed px-4 py-6 text-center transition-colors sm:px-5 sm:py-7 ${
                        isDragging
                            ? 'border-primary bg-accent/60'
                            : 'border-border bg-muted/40 hover:border-primary/50 hover:bg-muted/60'
                    }`}
                >
                    {busy ? (
                        <div className="flex w-full max-w-sm flex-col items-center gap-3 py-2" aria-live="polite">
                            {previewCroppedUrl ? (
                                <img
                                    src={previewCroppedUrl}
                                    alt="Auto-cropped document preview"
                                    className="border-border h-28 max-w-full w-auto rounded-md border object-contain shadow-sm"
                                />
                            ) : (
                                <div className="bg-primary/10 text-primary flex size-12 items-center justify-center rounded-full">
                                    <Loader2 className="size-6 animate-spin" aria-hidden="true" />
                                </div>
                            )}
                            <div className="flex items-center justify-center gap-2 text-sm font-medium">
                                <Loader2 className="text-primary size-4 shrink-0 animate-spin" aria-hidden="true" />
                                <span>
                                    {stage === 'cropping'
                                        ? 'Detecting document corners & straightening perspective…'
                                        : (detectedNotice ?? 'Extracting text with Tesseract OCR…')}
                                </span>
                            </div>
                            <progress
                                className="h-1.5 w-full max-w-52 overflow-hidden rounded-full"
                                aria-label="Scanning progress"
                            />
                        </div>
                    ) : (
                        <>
                            <div className="bg-primary/10 text-primary flex size-12 items-center justify-center rounded-full">
                                <ScanLine className="size-6" aria-hidden="true" />
                            </div>
                            <p className="mt-3 text-sm font-medium">
                                Scan live with real-time edge detection, or drop one or multiple document photos here
                            </p>
                            <p className="text-muted-foreground mt-1 text-xs">
                                Live camera highlights document edges in real time — select multiple gallery photos for batch upload
                            </p>

                            <div className="mt-5 flex w-full flex-col items-stretch justify-center gap-2 sm:w-auto sm:flex-row sm:flex-wrap sm:items-center">
                                <Button
                                    type="button"
                                    size="default"
                                    className="min-h-11 gap-2 px-4"
                                    onClick={() => setLiveCameraOpen(true)}
                                >
                                    <Camera className="size-4 shrink-0" aria-hidden="true" />
                                    Live Camera Scan
                                </Button>
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="default"
                                    className="min-h-11 gap-2 px-4"
                                    onClick={() => fileInputRef.current?.click()}
                                >
                                    <Upload className="size-4 shrink-0" aria-hidden="true" />
                                    Upload Image(s)
                                </Button>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="default"
                                    className="min-h-11 gap-2 px-4"
                                    onClick={() => void handleRunSample()}
                                >
                                    <Sparkles className="size-4 shrink-0" aria-hidden="true" />
                                    Try Sample Invoice
                                </Button>
                            </div>
                        </>
                    )}
                </div>
            )}

            {/* Enhancement filter + Compression / Output Size + Review toggle */}
            <div className="mt-4 flex flex-col gap-3">
                <div className="grid gap-3 lg:grid-cols-2">
                    <fieldset className="min-w-0">
                        <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wide uppercase">
                            Auto-Crop Enhancement
                        </legend>
                        <div className="grid gap-2 sm:grid-cols-3">
                            {ENHANCEMENT_OPTIONS.map((opt) => {
                                const checked = enhancement === opt.value;
                                return (
                                    <label
                                        key={opt.value}
                                        className={`flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                            checked
                                                ? 'border-primary bg-accent/60 text-foreground'
                                                : 'border-border bg-background hover:bg-muted/50'
                                        }`}
                                    >
                                        <input
                                            type="radio"
                                            name="enhancement_mode"
                                            value={opt.value}
                                            checked={checked}
                                            onChange={() => {
                                                setEnhancement(opt.value);
                                                if (pendingReview) {
                                                    void handleRefreshPendingReview(pendingReview.corners, opt.value);
                                                }
                                            }}
                                            disabled={busy}
                                            className="mt-0.5 size-4 shrink-0"
                                        />
                                        <span className="min-w-0">
                                            <span className="block truncate text-xs font-medium leading-tight">
                                                {opt.label}
                                            </span>
                                            <span className="text-muted-foreground mt-0.5 block truncate text-[11px]">
                                                {opt.hint}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    </fieldset>

                    <fieldset className="min-w-0">
                        <legend className="text-muted-foreground mb-2 inline-flex items-center gap-1.5 text-xs font-medium tracking-wide uppercase">
                            <Gauge className="size-3.5" aria-hidden="true" />
                            File Size &amp; Format
                        </legend>
                        <div className="grid gap-2 sm:grid-cols-3">
                            {OUTPUT_PRESET_LIST.map((preset) => {
                                const checked = outputPreset === preset.value;
                                return (
                                    <label
                                        key={preset.value}
                                        className={`flex min-w-0 cursor-pointer items-start gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors ${
                                            checked
                                                ? 'border-primary bg-accent/60 text-foreground'
                                                : 'border-border bg-background hover:bg-muted/50'
                                        }`}
                                    >
                                        <input
                                            type="radio"
                                            name="output_preset"
                                            value={preset.value}
                                            checked={checked}
                                            onChange={() => {
                                                onOutputPresetChange(preset.value);
                                                if (pendingReview) {
                                                    void handleRefreshPendingReview(
                                                        pendingReview.corners,
                                                        enhancement,
                                                        preset.value,
                                                    );
                                                }
                                            }}
                                            disabled={busy}
                                            className="mt-0.5 size-4 shrink-0"
                                        />
                                        <span className="min-w-0">
                                            <span className="block truncate text-xs font-medium leading-tight">
                                                {preset.label}
                                            </span>
                                            <span className="text-muted-foreground mt-0.5 block truncate text-[11px]">
                                                {preset.hint}
                                            </span>
                                        </span>
                                    </label>
                                );
                            })}
                        </div>
                    </fieldset>
                </div>

                <label
                    htmlFor={reviewToggleId}
                    className="text-muted-foreground inline-flex w-fit cursor-pointer items-center gap-2 text-xs"
                >
                    <input
                        id={reviewToggleId}
                        type="checkbox"
                        checked={reviewUploads}
                        onChange={(e) => setReviewUploads(e.target.checked)}
                        disabled={busy}
                        className="size-4 rounded"
                    />
                    <span>Review &amp; adjust crop corners before running OCR on single uploaded images</span>
                </label>
            </div>

            {error && (
                <div
                    role="alert"
                    className="border-destructive/40 bg-destructive/10 text-destructive mt-4 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-sm"
                >
                    <FileText className="size-4 shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                </div>
            )}

            <LiveCameraScanner
                open={liveCameraOpen}
                enhancement={enhancement}
                outputPreset={outputPreset}
                onClose={() => setLiveCameraOpen(false)}
                onConfirmCapture={handleLiveCaptureConfirm}
                onFallbackNativeCamera={() => cameraInputRef.current?.click()}
            />
        </section>
    );
}
