import { type CapturedDocumentPayload, LiveCameraScanner } from '@/components/live-camera-scanner';
import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Button } from '@/components/ui/button';
import {
    autoSmartCrop,
    createSampleDocumentFile,
    detectDocumentCorners,
    loadImageElement,
    type EnhancementMode,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import { type OcrStatus } from '@/types';
import { router } from '@inertiajs/react';
import { Camera, Check, FileText, Languages, Loader2, ScanLine, Sparkles, Upload, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';

interface DocumentScannerProps {
    ocrStatus: OcrStatus;
    onScanComplete?: () => void;
}

type PipelineStage = 'idle' | 'cropping' | 'reviewing' | 'uploading';

interface PendingUploadReview {
    originalFile: File;
    originalDataUrl: string;
    corners: QuadCorners;
    croppedDataUrl: string;
    croppedBlob: Blob;
    detected: boolean;
}

const ENHANCEMENT_OPTIONS: Array<{ value: EnhancementMode; label: string; hint: string }> = [
    { value: 'original', label: 'Original', hint: 'Natural perspective crop' },
    { value: 'enhance', label: 'Enhance', hint: 'Clean paper + crisp ink' },
    { value: 'bw', label: 'B&W', hint: 'Best for faded receipts' },
];

export function DocumentScanner({ ocrStatus, onScanComplete }: DocumentScannerProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const cameraInputRef = useRef<HTMLInputElement>(null);
    const fileInputId = useId();
    const cameraInputId = useId();
    const reviewToggleId = useId();

    const [enhancement, setEnhancement] = useState<EnhancementMode>('original');
    const [language, setLanguage] = useState<string>(ocrStatus.defaultLanguage || 'eng');
    const [reviewUploads, setReviewUploads] = useState<boolean>(false);
    const [liveCameraOpen, setLiveCameraOpen] = useState<boolean>(false);
    const [stage, setStage] = useState<PipelineStage>('idle');
    const [isDragging, setIsDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [previewCroppedUrl, setPreviewCroppedUrl] = useState<string | null>(null);
    const [detectedNotice, setDetectedNotice] = useState<string | null>(null);
    const [pendingReview, setPendingReview] = useState<PendingUploadReview | null>(null);
    const [refreshingReview, setRefreshingReview] = useState(false);

    const submitToOcrBackend = (
        originalFile: File,
        croppedBlob: Blob,
        croppedDataUrl: string,
        corners: QuadCorners,
        detected: boolean,
        modeOverride?: EnhancementMode,
    ) => {
        const appliedMode = modeOverride ?? enhancement;
        setError(null);
        setPendingReview(null);
        setPreviewCroppedUrl(croppedDataUrl);
        setDetectedNotice(
            detected ? 'Document cropped & straightened. Extracting text with OCR…' : 'Running OCR on document…',
        );
        setStage('uploading');

        const croppedFile = new File([croppedBlob], 'cropped-document.png', { type: 'image/png' });
        const formData = new FormData();
        formData.append('original_image', originalFile);
        formData.append('cropped_image', croppedFile);
        formData.append('crop_corners', JSON.stringify(corners));
        formData.append('enhancement_mode', appliedMode);
        formData.append('ocr_language', language);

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
                const warped = await warpAndEnhanceDocument(img, det.corners, enhancement);

                setPendingReview({
                    originalFile: file,
                    originalDataUrl,
                    corners: det.corners,
                    croppedDataUrl: warped.dataUrl,
                    croppedBlob: warped.blob,
                    detected: det.detected,
                });
                setStage('reviewing');
                return;
            }

            const cropResult = await autoSmartCrop(file, enhancement);
            submitToOcrBackend(
                file,
                cropResult.blob,
                cropResult.dataUrl,
                cropResult.corners,
                cropResult.detected,
            );
        } catch (err) {
            setStage('idle');
            setError(err instanceof Error ? err.message : 'Unable to auto-crop this image.');
        } finally {
            if (fileInputRef.current) fileInputRef.current.value = '';
            if (cameraInputRef.current) cameraInputRef.current.value = '';
        }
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
        );
    };

    const handleRefreshPendingReview = async (cornersOverride?: QuadCorners, modeOverride?: EnhancementMode) => {
        if (!pendingReview) return;
        const targetCorners = cornersOverride ?? pendingReview.corners;
        const targetMode = modeOverride ?? enhancement;
        setRefreshingReview(true);
        try {
            const img = await loadImageElement(pendingReview.originalDataUrl);
            const warped = await warpAndEnhanceDocument(img, targetCorners, targetMode);
            setPendingReview((prev) =>
                prev
                    ? {
                          ...prev,
                          corners: targetCorners,
                          croppedDataUrl: warped.dataUrl,
                          croppedBlob: warped.blob,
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
            const warped = await warpAndEnhanceDocument(img, pendingReview.corners, enhancement);
            submitToOcrBackend(
                pendingReview.originalFile,
                warped.blob,
                warped.dataUrl,
                pendingReview.corners,
                pendingReview.detected,
            );
        } catch {
            setStage('idle');
            setError('Failed to apply crop.');
        } finally {
            setRefreshingReview(false);
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>, forceReview = false) => {
        const file = e.target.files?.[0];
        if (file) {
            void processImageFile(file, forceReview);
        }
    };

    const handleDrop = (e: React.DragEvent<HTMLDivElement>) => {
        e.preventDefault();
        setIsDragging(false);
        const file = e.dataTransfer.files?.[0];
        if (file) {
            void processImageFile(file);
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

    const busy = stage === 'cropping' || stage === 'uploading';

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
                        Open the live camera to see real-time green document edges while capturing, or upload any Khmer / English photo.
                    </p>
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

            {/* Hidden inputs for gallery upload and native camera fallback */}
            <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept="image/*"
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

            {/* Pre-OCR Interactive Review State */}
            {stage === 'reviewing' && pendingReview ? (
                <div className="bg-muted/30 border-border mt-4 min-w-0 space-y-4 rounded-xl border p-3.5 sm:p-4">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="min-w-0">
                            <h3 className="text-sm font-semibold">Fine-Tune Crop &amp; Preview</h3>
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
                                Scan live with real-time edge detection, or drop a document photo here
                            </p>
                            <p className="text-muted-foreground mt-1 text-xs">
                                Live camera highlights document edges in real time — tap Capture whenever you&apos;re ready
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
                                    Upload Image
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

            {/* Enhancement filter radio group + optional upload review checkbox */}
            <div className="mt-4 flex flex-col gap-3">
                <fieldset>
                    <legend className="text-muted-foreground mb-2 text-xs font-medium tracking-wide uppercase">
                        Auto-Crop Enhancement
                    </legend>
                    <div className="grid gap-2 sm:grid-cols-3">
                        {ENHANCEMENT_OPTIONS.map((opt) => {
                            const checked = enhancement === opt.value;
                            return (
                                <label
                                    key={opt.value}
                                    className={`flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2.5 text-left transition-colors ${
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
                                        className="mt-0.5 size-4"
                                    />
                                    <span className="min-w-0">
                                        <span className="block text-sm font-medium leading-tight">{opt.label}</span>
                                        <span className="text-muted-foreground mt-0.5 block text-xs">{opt.hint}</span>
                                    </span>
                                </label>
                            );
                        })}
                    </div>
                </fieldset>

                <label htmlFor={reviewToggleId} className="inline-flex w-fit cursor-pointer items-center gap-2 text-xs text-muted-foreground">
                    <input
                        id={reviewToggleId}
                        type="checkbox"
                        checked={reviewUploads}
                        onChange={(e) => setReviewUploads(e.target.checked)}
                        disabled={busy}
                        className="size-4 rounded"
                    />
                    <span>Review &amp; adjust crop corners before running OCR on uploaded images</span>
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
                onClose={() => setLiveCameraOpen(false)}
                onConfirmCapture={handleLiveCaptureConfirm}
                onFallbackNativeCamera={() => cameraInputRef.current?.click()}
            />
        </section>
    );
}
