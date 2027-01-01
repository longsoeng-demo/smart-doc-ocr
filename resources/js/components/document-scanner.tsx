import { Button } from '@/components/ui/button';
import {
    autoSmartCrop,
    createSampleDocumentFile,
    type EnhancementMode,
    type QuadCorners,
} from '@/lib/smart-crop';
import { router } from '@inertiajs/react';
import { Camera, FileText, Loader2, ScanLine, Sparkles, Upload } from 'lucide-react';
import { useId, useRef, useState } from 'react';

interface DocumentScannerProps {
    languages: string[];
    ocrAvailable: boolean;
    onScanComplete?: () => void;
}

type PipelineStage = 'idle' | 'cropping' | 'uploading';

const ENHANCEMENT_OPTIONS: Array<{ value: EnhancementMode; label: string; hint: string }> = [
    { value: 'enhance', label: 'Smart Enhance', hint: 'Clean paper + crisp ink' },
    { value: 'original', label: 'Original Color', hint: 'Natural perspective crop' },
    { value: 'bw', label: 'High-Contrast B&W', hint: 'Best for faded receipts' },
];

export function DocumentScanner({ languages, ocrAvailable, onScanComplete }: DocumentScannerProps) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const cameraInputRef = useRef<HTMLInputElement>(null);
    const fileInputId = useId();
    const cameraInputId = useId();
    const langSelectId = useId();

    const [enhancement, setEnhancement] = useState<EnhancementMode>('enhance');
    const [language, setLanguage] = useState<string>(languages[0] ?? 'eng');
    const [stage, setStage] = useState<PipelineStage>('idle');
    const [isDragging, setIsDragging] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [previewCroppedUrl, setPreviewCroppedUrl] = useState<string | null>(null);
    const [detectedNotice, setDetectedNotice] = useState<string | null>(null);

    const processImageFile = async (file: File) => {
        if (!file.type.startsWith('image/')) {
            setError('Please select a valid image file (JPG, PNG, or WebP).');
            return;
        }

        setError(null);
        setDetectedNotice(null);
        setStage('cropping');

        try {
            const cropResult = await autoSmartCrop(file, enhancement);
            setPreviewCroppedUrl(cropResult.dataUrl);
            setDetectedNotice(
                cropResult.detected
                    ? `Document edges auto-detected (${Math.round(cropResult.coverageRatio * 100)}% frame area). Running OCR…`
                    : 'Auto-framed document boundaries. Running OCR…',
            );

            setStage('uploading');
            const croppedFile = new File([cropResult.blob], 'cropped-document.png', { type: 'image/png' });

            const formData = new FormData();
            formData.append('original_image', file);
            formData.append('cropped_image', croppedFile);
            formData.append('crop_corners', JSON.stringify(cropResult.corners as QuadCorners));
            formData.append('enhancement_mode', enhancement);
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
        } catch (err) {
            setStage('idle');
            setError(err instanceof Error ? err.message : 'Unable to auto-crop this image.');
        } finally {
            if (fileInputRef.current) fileInputRef.current.value = '';
            if (cameraInputRef.current) cameraInputRef.current.value = '';
        }
    };

    const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        if (file) {
            void processImageFile(file);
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
            await processImageFile(sampleFile);
        } catch {
            setError('Could not generate the sample document.');
        }
    };

    const busy = stage !== 'idle';

    return (
        <section aria-labelledby="scanner-heading" className="bg-card border-border rounded-xl border p-5 shadow-xs sm:p-6">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                    <h2 id="scanner-heading" className="text-base font-semibold tracking-tight">
                        Instant Smart Crop &amp; OCR
                    </h2>
                    <p className="text-muted-foreground mt-0.5 text-sm">
                        Take or drop any document photo — edges are auto-detected, perspective-straightened, and read with OCR automatically.
                    </p>
                </div>

                {languages.length > 1 && (
                    <div className="flex items-center gap-2">
                        <label htmlFor={langSelectId} className="text-muted-foreground text-xs font-medium">
                            OCR Language
                        </label>
                        <select
                            id={langSelectId}
                            value={language}
                            onChange={(e) => setLanguage(e.target.value)}
                            disabled={busy}
                            className="border-input bg-background text-foreground rounded-md border px-2.5 py-1.5 text-sm"
                        >
                            {languages.map((lang) => (
                                <option key={lang} value={lang}>
                                    {lang.toUpperCase()}
                                </option>
                            ))}
                        </select>
                    </div>
                )}
            </div>

            {!ocrAvailable && (
                <div
                    role="alert"
                    className="mt-4 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3.5 py-2.5 text-sm text-amber-800 dark:text-amber-300"
                >
                    Tesseract OCR binary was not detected on this host. Smart auto-crop still runs, and you can install{' '}
                    <code className="font-mono text-xs">tesseract-ocr</code> for server-side text extraction.
                </div>
            )}

            {/* Hidden file inputs for gallery upload and direct mobile camera capture */}
            <input
                ref={fileInputRef}
                id={fileInputId}
                type="file"
                accept="image/*"
                onChange={handleFileChange}
                className="sr-only"
                disabled={busy}
            />
            <input
                ref={cameraInputRef}
                id={cameraInputId}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handleFileChange}
                className="sr-only"
                disabled={busy}
            />

            {/* Drag-and-drop / capture surface */}
            <div
                onDragOver={(e) => {
                    e.preventDefault();
                    if (!busy) setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={handleDrop}
                className={`mt-4 flex flex-col items-center justify-center rounded-xl border-2 border-dashed px-5 py-7 text-center transition-colors ${
                    isDragging
                        ? 'border-primary bg-accent/60'
                        : 'border-border bg-muted/40 hover:border-primary/50 hover:bg-muted/60'
                }`}
            >
                {busy ? (
                    <div className="flex flex-col items-center gap-3 py-2" aria-live="polite">
                        {previewCroppedUrl ? (
                            <img
                                src={previewCroppedUrl}
                                alt="Auto-cropped document preview"
                                className="border-border h-28 w-auto rounded-md border object-contain shadow-sm"
                            />
                        ) : (
                            <div className="bg-primary/10 text-primary flex size-12 items-center justify-center rounded-full">
                                <Loader2 className="size-6 animate-spin" aria-hidden="true" />
                            </div>
                        )}
                        <div className="flex items-center gap-2 text-sm font-medium">
                            <Loader2 className="text-primary size-4 animate-spin" aria-hidden="true" />
                            <span>
                                {stage === 'cropping'
                                    ? 'Detecting document corners & straightening perspective…'
                                    : (detectedNotice ?? 'Extracting text with Tesseract OCR…')}
                            </span>
                        </div>
                        <progress className="h-1.5 w-52 overflow-hidden rounded-full" aria-label="Scanning progress" />
                    </div>
                ) : (
                    <>
                        <div className="bg-primary/10 text-primary flex size-12 items-center justify-center rounded-full">
                            <ScanLine className="size-6" aria-hidden="true" />
                        </div>
                        <p className="mt-3 text-sm font-medium">
                            Drop a document photo here, or capture directly from your camera
                        </p>
                        <p className="text-muted-foreground mt-1 text-xs">
                            JPG, PNG, or WebP up to 15 MB — zero manual cropping required
                        </p>

                        <div className="mt-5 flex flex-wrap items-center justify-center gap-2.5">
                            <Button
                                type="button"
                                size="default"
                                className="min-h-11 gap-2 px-4"
                                onClick={() => cameraInputRef.current?.click()}
                            >
                                <Camera className="size-4" aria-hidden="true" />
                                Take Photo
                            </Button>
                            <Button
                                type="button"
                                variant="secondary"
                                size="default"
                                className="min-h-11 gap-2 px-4"
                                onClick={() => fileInputRef.current?.click()}
                            >
                                <Upload className="size-4" aria-hidden="true" />
                                Upload Image
                            </Button>
                            <Button
                                type="button"
                                variant="outline"
                                size="default"
                                className="min-h-11 gap-2 px-4"
                                onClick={() => void handleRunSample()}
                            >
                                <Sparkles className="size-4" aria-hidden="true" />
                                Try Sample Invoice
                            </Button>
                        </div>
                    </>
                )}
            </div>

            {/* Enhancement filter radio group (Modern Web Guidance: 3 exclusive choices -> radio buttons) */}
            <fieldset className="mt-4">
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
                                    onChange={() => setEnhancement(opt.value)}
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

            {error && (
                <div
                    role="alert"
                    className="border-destructive/40 bg-destructive/10 text-destructive mt-4 flex items-center gap-2 rounded-lg border px-3.5 py-2.5 text-sm"
                >
                    <FileText className="size-4 shrink-0" aria-hidden="true" />
                    <span>{error}</span>
                </div>
            )}
        </section>
    );
}
