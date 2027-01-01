import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Button } from '@/components/ui/button';
import {
    DEFAULT_INSET_CORNERS,
    detectDocumentCorners,
    detectDocumentCornersFromVideo,
    formatBytes,
    loadImageElement,
    smoothQuadCorners,
    type EnhancementMode,
    type ImageOutputPreset,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import {
    Camera,
    Check,
    Crop,
    Eye,
    Flashlight,
    FlashlightOff,
    Loader2,
    RefreshCw,
    RotateCcw,
    RotateCw,
    X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface CapturedDocumentPayload {
    originalFile: File;
    croppedBlob: Blob;
    croppedDataUrl: string;
    mimeType: 'image/jpeg' | 'image/png';
    extension: 'jpg' | 'png';
    corners: QuadCorners;
    enhancementMode: EnhancementMode;
    detected: boolean;
}

interface LiveCameraScannerProps {
    open: boolean;
    enhancement: EnhancementMode;
    outputPreset?: ImageOutputPreset;
    confirmLabel?: string;
    onClose: () => void;
    onConfirmCapture: (payload: CapturedDocumentPayload) => void;
    onFallbackNativeCamera: () => void;
}

type RotationAngle = 0 | 90 | 180 | 270;

interface ReviewState {
    originalFile: File;
    originalDataUrl: string;
    corners: QuadCorners;
    rotation: RotationAngle;
    croppedDataUrl: string;
    croppedBlob: Blob;
    detected: boolean;
}

type ReviewTab = 'crop' | 'preview';

const CAMERA_FILTERS: Array<{ value: EnhancementMode; label: string; videoFilter: string }> = [
    { value: 'enhance', label: 'Enhance', videoFilter: 'contrast(1.16) brightness(1.06)' },
    { value: 'original', label: 'Original', videoFilter: 'none' },
    { value: 'bw', label: 'B&W', videoFilter: 'grayscale(1) contrast(1.45) brightness(1.08)' },
];

export function LiveCameraScanner({
    open,
    enhancement,
    outputPreset = 'balanced',
    confirmLabel,
    onClose,
    onConfirmCapture,
    onFallbackNativeCamera,
}: LiveCameraScannerProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const videoRef = useRef<HTMLVideoElement>(null);
    const workCanvasRef = useRef<HTMLCanvasElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const rafRef = useRef<number | null>(null);
    const lastDetectRef = useRef<number>(0);
    const smoothedCornersRef = useRef<QuadCorners | null>(null);
    const missFramesRef = useRef<number>(0);
    const captureLockRef = useRef<boolean>(false);
    const torchCheckTimerRef = useRef<number | null>(null);

    const titleId = useId();
    const maskId = useId();

    const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
    const [activeFilter, setActiveFilter] = useState<EnhancementMode>(enhancement ?? 'enhance');
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [startingCamera, setStartingCamera] = useState<boolean>(false);
    const [torchSupported, setTorchSupported] = useState<boolean>(false);
    const [torchOn, setTorchOn] = useState<boolean>(false);

    // Real-time detection HUD state
    const [liveCorners, setLiveCorners] = useState<QuadCorners | null>(null);
    const [isDetected, setIsDetected] = useState<boolean>(false);

    // Post-capture review state
    const [review, setReview] = useState<ReviewState | null>(null);
    const [reviewTab, setReviewTab] = useState<ReviewTab>('crop');
    const [updatingPreview, setUpdatingPreview] = useState<boolean>(false);

    useEffect(() => {
        if (open) {
            setActiveFilter(enhancement ?? 'enhance');
        }
    }, [open, enhancement]);

    const stopStream = useCallback(() => {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (torchCheckTimerRef.current !== null) {
            window.clearTimeout(torchCheckTimerRef.current);
            torchCheckTimerRef.current = null;
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((track) => {
                if (track.kind === 'video') {
                    void track
                        .applyConstraints({ advanced: [{ torch: false } as MediaTrackConstraintSet] })
                        .catch(() => {});
                }
                track.stop();
            });
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setTorchOn(false);
        setTorchSupported(false);
    }, []);

    const rebuildReviewPreview = useCallback(
        async (
            originalDataUrl: string,
            corners: QuadCorners,
            filter: EnhancementMode,
            rotation: RotationAngle,
        ) => {
            setUpdatingPreview(true);
            try {
                const img = await loadImageElement(originalDataUrl);
                const warped = await warpAndEnhanceDocument(img, corners, filter, rotation, outputPreset);
                setReview((prev) =>
                    prev
                        ? {
                              ...prev,
                              corners,
                              rotation,
                              croppedDataUrl: warped.dataUrl,
                              croppedBlob: warped.blob,
                          }
                        : null,
                );
            } finally {
                setUpdatingPreview(false);
            }
        },
        [outputPreset],
    );

    const captureCurrentFrame = useCallback(async () => {
        const video = videoRef.current;
        const videoTrack = streamRef.current?.getVideoTracks()[0];
        if (!video || !video.videoWidth || !video.videoHeight || captureLockRef.current) return;
        captureLockRef.current = true;

        try {
            let originalBlob: Blob | null = null;

            // 1. Prefer full-sensor hardware still capture (ImageCapture API) where available
            //    This produces crisp 12MP+ photos with hardware autofocus & HDR instead of video frames.
            const ImageCaptureCtor = (
                window as unknown as {
                    ImageCapture?: new (track: MediaStreamTrack) => { takePhoto: () => Promise<Blob> };
                }
            ).ImageCapture;

            if (videoTrack && ImageCaptureCtor) {
                try {
                    const capturer = new ImageCaptureCtor(videoTrack);
                    originalBlob = await capturer.takePhoto();
                } catch {
                    originalBlob = null;
                }
            }

            // 2. Fallback: highest-resolution video frame at JPEG 0.97 quality
            if (!originalBlob) {
                const fullCanvas = document.createElement('canvas');
                fullCanvas.width = video.videoWidth;
                fullCanvas.height = video.videoHeight;
                const ctx = fullCanvas.getContext('2d');
                if (!ctx) {
                    captureLockRef.current = false;
                    return;
                }
                ctx.drawImage(video, 0, 0, fullCanvas.width, fullCanvas.height);
                originalBlob = await new Promise<Blob>((resolve, reject) => {
                    fullCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Capture failed'))), 'image/jpeg', 0.97);
                });
            }

            const originalDataUrl = await new Promise<string>((resolve, reject) => {
                const reader = new FileReader();
                reader.onload = () => resolve(String(reader.result));
                reader.onerror = () => reject(new Error('Could not read captured photo'));
                reader.readAsDataURL(originalBlob!);
            });

            const ext = originalBlob.type === 'image/png' ? 'png' : 'jpg';
            const originalFile = new File([originalBlob], `camera-scan-${Date.now()}.${ext}`, {
                type: originalBlob.type || 'image/jpeg',
            });

            stopStream();

            const img = await loadImageElement(originalDataUrl);
            const highResDetection = detectDocumentCorners(img, 420);
            const chosenCorners =
                highResDetection.detected && highResDetection.score >= 0.38
                    ? highResDetection.corners
                    : (smoothedCornersRef.current ?? highResDetection.corners ?? DEFAULT_INSET_CORNERS);

            const warped = await warpAndEnhanceDocument(img, chosenCorners, activeFilter, 0, outputPreset);

            setReviewTab('crop');
            setReview({
                originalFile,
                originalDataUrl,
                corners: chosenCorners,
                rotation: 0,
                croppedDataUrl: warped.dataUrl,
                croppedBlob: warped.blob,
                detected: highResDetection.detected || smoothedCornersRef.current !== null,
            });
        } catch {
            setCameraError('Could not capture photo from camera. Please try again.');
        } finally {
            captureLockRef.current = false;
        }
    }, [activeFilter, outputPreset, stopStream]);

    const startCamera = useCallback(
        async (mode: 'environment' | 'user') => {
            stopStream();
            setCameraError(null);
            setLiveCorners(null);
            setIsDetected(false);
            smoothedCornersRef.current = null;
            missFramesRef.current = 0;

            if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
                const isInsecure = typeof window !== 'undefined' && !window.isSecureContext;
                setCameraError(
                    isInsecure
                        ? 'Real-time camera viewfinder requires HTTPS on mobile browsers. Enable HTTPS on your server, or use the Device Camera button below.'
                        : 'Live camera API is not supported in this browser. Use the Device Camera button below.',
                );
                return;
            }

            setStartingCamera(true);
            try {
                const stream = await navigator.mediaDevices.getUserMedia({
                    video: {
                        facingMode: { ideal: mode },
                        width: { ideal: 3840 },
                        height: { ideal: 2160 },
                    },
                    audio: false,
                });

                streamRef.current = stream;

                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    await videoRef.current.play();
                }

                // Request continuous autofocus, auto-exposure, and auto white-balance for sharp document text
                const activeTrack = stream.getVideoTracks()[0];
                if (activeTrack && typeof activeTrack.getCapabilities === 'function') {
                    const caps = activeTrack.getCapabilities() as MediaTrackCapabilities & {
                        focusMode?: string[];
                        exposureMode?: string[];
                        whiteBalanceMode?: string[];
                    };
                    const advancedConstraints: Record<string, string>[] = [];
                    if (caps.focusMode?.includes('continuous')) advancedConstraints.push({ focusMode: 'continuous' });
                    if (caps.exposureMode?.includes('continuous')) advancedConstraints.push({ exposureMode: 'continuous' });
                    if (caps.whiteBalanceMode?.includes('continuous')) {
                        advancedConstraints.push({ whiteBalanceMode: 'continuous' });
                    }
                    if (advancedConstraints.length > 0) {
                        void activeTrack
                            .applyConstraints({ advanced: advancedConstraints as MediaTrackConstraintSet[] })
                            .catch(() => {});
                    }
                }

                const detectTorchSupport = () => {
                    const track = stream.getVideoTracks()[0];
                    if (!track || typeof track.getCapabilities !== 'function') {
                        setTorchSupported(false);
                        return;
                    }
                    const caps = track.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
                    setTorchSupported(caps.torch === true);
                };

                detectTorchSupport();
                torchCheckTimerRef.current = window.setTimeout(detectTorchSupport, 350);

                setStartingCamera(false);

                if (!workCanvasRef.current) {
                    workCanvasRef.current = document.createElement('canvas');
                }

                const tick = (now: number) => {
                    const vid = videoRef.current;
                    if (!vid || !streamRef.current) return;

                    if (now - lastDetectRef.current >= 100 && vid.readyState >= 2 && vid.videoWidth > 0) {
                        lastDetectRef.current = now;
                        const det = detectDocumentCornersFromVideo(vid, workCanvasRef.current!, 260);

                        if (det.detected) {
                            missFramesRef.current = 0;
                            const smoothed = smoothQuadCorners(smoothedCornersRef.current, det.corners, 0.38);
                            smoothedCornersRef.current = smoothed;
                            setLiveCorners(smoothed);
                            setIsDetected(true);
                        } else {
                            missFramesRef.current += 1;
                            if (missFramesRef.current >= 4) {
                                smoothedCornersRef.current = null;
                                setLiveCorners(null);
                                setIsDetected(false);
                            }
                        }
                    }

                    rafRef.current = requestAnimationFrame(tick);
                };

                rafRef.current = requestAnimationFrame(tick);
            } catch (err) {
                setStartingCamera(false);
                const message =
                    err instanceof DOMException && err.name === 'NotAllowedError'
                        ? 'Camera permission was denied. Allow camera access in your browser settings, or use the Device Camera button below.'
                        : 'Could not start the live camera. Make sure no other app is using it, or use the Device Camera button below.';
                setCameraError(message);
            }
        },
        [stopStream],
    );

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        if (open) {
            setReview(null);
            if (!dialog.open) {
                dialog.showModal();
            }
            void startCamera(facingMode);
        } else {
            stopStream();
            setReview(null);
            if (dialog.open) {
                dialog.close();
            }
        }

        return () => {
            stopStream();
        };
    }, [open, facingMode, startCamera, stopStream]);

    useEffect(() => {
        const dialog = dialogRef.current;
        if (!dialog) return;

        const handleClose = () => {
            stopStream();
            onClose();
        };
        dialog.addEventListener('close', handleClose);
        return () => dialog.removeEventListener('close', handleClose);
    }, [onClose, stopStream]);

    const handleToggleTorch = async () => {
        const track = streamRef.current?.getVideoTracks()[0];
        if (!track) return;

        const next = !torchOn;
        try {
            await track.applyConstraints({
                advanced: [{ torch: next } as MediaTrackConstraintSet],
            });
            setTorchOn(next);
        } catch {
            try {
                await track.applyConstraints({ torch: next } as MediaTrackConstraints);
                setTorchOn(next);
            } catch {
                // Device/browser does not actually support web torch; hide the control cleanly
                setTorchOn(false);
                setTorchSupported(false);
            }
        }
    };

    const handleFilterChange = (nextFilter: EnhancementMode) => {
        setActiveFilter(nextFilter);
        if (review) {
            void rebuildReviewPreview(review.originalDataUrl, review.corners, nextFilter, review.rotation);
        }
    };

    const handleRotate90 = () => {
        if (!review) return;
        const nextRotation = (((review.rotation + 90) % 360) as RotationAngle);
        void rebuildReviewPreview(review.originalDataUrl, review.corners, activeFilter, nextRotation);
    };

    const handleRetake = () => {
        setReview(null);
        void startCamera(facingMode);
    };

    const handleAdjustCorners = (nextCorners: QuadCorners) => {
        if (!review) return;
        setReview((prev) => (prev ? { ...prev, corners: nextCorners } : null));
    };

    const handleCommitCorners = (committedCorners: QuadCorners) => {
        if (!review) return;
        void rebuildReviewPreview(review.originalDataUrl, committedCorners, activeFilter, review.rotation);
    };

    const handleConfirm = async () => {
        if (!review) return;
        setUpdatingPreview(true);
        try {
            const img = await loadImageElement(review.originalDataUrl);
            const warped = await warpAndEnhanceDocument(
                img,
                review.corners,
                activeFilter,
                review.rotation,
                outputPreset,
            );
            onConfirmCapture({
                originalFile: review.originalFile,
                croppedBlob: warped.blob,
                croppedDataUrl: warped.dataUrl,
                mimeType: warped.mimeType,
                extension: warped.extension,
                corners: review.corners,
                enhancementMode: activeFilter,
                detected: review.detected,
            });
            onClose();
        } finally {
            setUpdatingPreview(false);
        }
    };

    const polygonPoints = liveCorners
        ? liveCorners.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ')
        : '';

    const activeFilterConfig = CAMERA_FILTERS.find((f) => f.value === activeFilter) ?? CAMERA_FILTERS[0];

    const statusLabel = isDetected
        ? 'Document detected — tap Capture'
        : 'Align document inside frame';

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            className="bg-neutral-950 text-white m-0 h-dvh max-h-dvh w-screen max-w-none overflow-hidden border-0 p-0"
        >
            <div className="flex h-full w-full flex-col overflow-hidden">
                {/* Top Header */}
                <div className="flex shrink-0 items-center justify-between gap-2 border-b border-white/10 bg-neutral-950/95 px-3 py-2.5 sm:px-4">
                    <div className="flex min-w-0 items-center gap-2">
                        <Camera className="size-4 shrink-0 text-emerald-400" aria-hidden="true" />
                        <h1 id={titleId} className="truncate text-sm font-semibold tracking-tight">
                            {review ? 'Review Scan' : 'Live Scanner'}
                        </h1>
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                        {!review && !cameraError && (
                            <>
                                {torchSupported && facingMode === 'environment' && (
                                    <button
                                        type="button"
                                        onClick={() => void handleToggleTorch()}
                                        disabled={startingCamera}
                                        aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                                        aria-pressed={torchOn}
                                        className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition-colors disabled:opacity-50 sm:px-3 ${
                                            torchOn
                                                ? 'border-amber-400 bg-amber-500/25 text-amber-200'
                                                : 'border-white/20 bg-white/10 text-white hover:bg-white/20'
                                        }`}
                                    >
                                        {torchOn ? (
                                            <Flashlight className="size-3.5 text-amber-300" aria-hidden="true" />
                                        ) : (
                                            <FlashlightOff className="size-3.5" aria-hidden="true" />
                                        )}
                                        <span>{torchOn ? 'On' : 'Flash'}</span>
                                    </button>
                                )}

                                <button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        onFallbackNativeCamera();
                                    }}
                                    aria-label="Open phone native HD camera"
                                    className="inline-flex min-h-9 items-center gap-1 rounded-full border border-white/20 bg-white/10 px-2.5 text-xs font-medium text-white hover:bg-white/20"
                                >
                                    <span>HD</span>
                                </button>

                                <button
                                    type="button"
                                    onClick={() => setFacingMode((m) => (m === 'environment' ? 'user' : 'environment'))}
                                    aria-label="Switch camera"
                                    className="flex size-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white hover:bg-white/20"
                                >
                                    <RefreshCw className="size-4" aria-hidden="true" />
                                </button>
                            </>
                        )}

                        <button
                            type="button"
                            onClick={onClose}
                            aria-label="Close scanner"
                            className="flex size-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white hover:bg-white/20"
                        >
                            <X className="size-4" aria-hidden="true" />
                        </button>
                    </div>
                </div>

                {/* Main Body: One-Screen Post-Capture Review OR Live Viewfinder */}
                {review ? (
                    <>
                        {/* Mobile Segmented Switcher (Adjust Crop <-> Preview Result with live thumbnail) */}
                        <div className="shrink-0 border-b border-white/10 bg-neutral-950 px-3 py-2 md:hidden">
                            <div
                                role="tablist"
                                aria-label="Review view mode"
                                className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/5 p-1"
                            >
                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={reviewTab === 'crop'}
                                    onClick={() => setReviewTab('crop')}
                                    className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${
                                        reviewTab === 'crop'
                                            ? 'bg-emerald-600 text-white shadow-xs'
                                            : 'text-white/75 hover:text-white'
                                    }`}
                                >
                                    <Crop className="size-3.5 shrink-0" aria-hidden="true" />
                                    <span className="truncate">Adjust Crop</span>
                                </button>

                                <button
                                    type="button"
                                    role="tab"
                                    aria-selected={reviewTab === 'preview'}
                                    onClick={() => setReviewTab('preview')}
                                    className={`flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-medium transition-colors ${
                                        reviewTab === 'preview'
                                            ? 'bg-emerald-600 text-white shadow-xs'
                                            : 'text-white/75 hover:text-white'
                                    }`}
                                >
                                    <img
                                        src={review.croppedDataUrl}
                                        alt=""
                                        className="h-6 w-5 shrink-0 rounded-[3px] border border-white/40 bg-white object-cover"
                                    />
                                    <Eye className="size-3.5 shrink-0" aria-hidden="true" />
                                    <span className="truncate">Preview</span>
                                    {updatingPreview && (
                                        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                                    )}
                                </button>
                            </div>
                        </div>

                        {/* Center Stage */}
                        <div className="flex min-h-0 flex-1 flex-col overflow-x-hidden overflow-y-auto bg-black px-3 py-2.5 md:px-6 md:py-4">
                            <div className="mx-auto grid w-full max-w-5xl min-w-0 flex-1 items-center gap-4 md:grid-cols-2">
                                {/* Panel 1: Fine-Tune Crop */}
                                <div
                                    className={`min-w-0 flex-col gap-2 ${
                                        reviewTab === 'crop' ? 'flex' : 'hidden md:flex'
                                    }`}
                                >
                                    <SmartCropOverlay
                                        imageUrl={review.originalDataUrl}
                                        alt="Captured photo with adjustable crop corners"
                                        corners={review.corners}
                                        editable
                                        imageClassName="max-h-[calc(100dvh-275px)] md:max-h-[calc(100dvh-230px)]"
                                        onChange={handleAdjustCorners}
                                        onCommit={handleCommitCorners}
                                    />
                                </div>

                                {/* Panel 2: Cropped Result Preview + Rotate 90° */}
                                <div
                                    className={`min-w-0 flex-col gap-2 ${
                                        reviewTab === 'preview' ? 'flex' : 'hidden md:flex'
                                    }`}
                                >
                                    <div className="flex flex-wrap items-center justify-between gap-2">
                                        <span className="truncate text-xs font-medium text-white/85">
                                            Cropped Result ({activeFilterConfig.label} · {formatBytes(review.croppedBlob.size)})
                                        </span>
                                        <div className="flex items-center gap-2">
                                            {updatingPreview && (
                                                <span className="inline-flex items-center gap-1 text-xs text-emerald-300">
                                                    <Loader2 className="size-3 animate-spin" aria-hidden="true" />
                                                    Updating…
                                                </span>
                                            )}
                                            <button
                                                type="button"
                                                onClick={handleRotate90}
                                                disabled={updatingPreview}
                                                className="inline-flex min-h-8 items-center gap-1 rounded-md border border-white/20 bg-white/10 px-2.5 text-xs text-white hover:bg-white/20"
                                            >
                                                <RotateCw className="size-3" aria-hidden="true" />
                                                Rotate 90°
                                            </button>
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-center overflow-hidden rounded-lg border border-white/15 bg-neutral-900/90 p-2.5">
                                        <img
                                            src={review.croppedDataUrl}
                                            alt="Straightened document preview"
                                            className="max-h-[calc(100dvh-305px)] max-w-full w-auto rounded bg-white object-contain shadow-lg md:max-h-[calc(100dvh-250px)]"
                                        />
                                    </div>
                                </div>
                            </div>
                        </div>

                        {/* Sticky Bottom Controls: Filter Pills + Retake / Confirm */}
                        <div className="shrink-0 space-y-2.5 border-t border-white/10 bg-neutral-950/95 px-3 pt-2.5 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-4">
                            <div
                                role="radiogroup"
                                aria-label="Document filter"
                                className="mx-auto flex w-full max-w-md items-center gap-1.5"
                            >
                                {CAMERA_FILTERS.map((f) => {
                                    const selected = activeFilter === f.value;
                                    return (
                                        <button
                                            key={f.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            disabled={updatingPreview}
                                            onClick={() => handleFilterChange(f.value)}
                                            className={`min-h-8 flex-1 truncate rounded-full border px-2 text-xs font-medium transition-colors ${
                                                selected
                                                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                                                    : 'border-white/15 bg-white/5 text-white/75 hover:bg-white/10'
                                            }`}
                                        >
                                            {f.label}
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="mx-auto flex w-full max-w-4xl items-center justify-between gap-2.5">
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={handleRetake}
                                    disabled={updatingPreview}
                                    className="min-h-11 gap-1.5 border-white/25 bg-transparent px-3.5 text-white hover:bg-white/10 hover:text-white sm:px-4"
                                >
                                    <RotateCcw className="size-4 shrink-0" aria-hidden="true" />
                                    <span>Retake</span>
                                </Button>

                                <Button
                                    type="button"
                                    onClick={() => void handleConfirm()}
                                    disabled={updatingPreview}
                                    className="min-h-11 flex-1 gap-1.5 bg-emerald-600 px-4 text-white hover:bg-emerald-500 sm:flex-none sm:px-5"
                                >
                                    {updatingPreview ? (
                                        <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden="true" />
                                    ) : (
                                        <Check className="size-4 shrink-0" aria-hidden="true" />
                                    )}
                                    <span className="truncate">{confirmLabel ?? 'Use Crop & Run OCR'}</span>
                                </Button>
                            </div>
                        </div>
                    </>
                ) : cameraError ? (
                    <div className="flex flex-1 flex-col items-center justify-center p-5 text-center">
                        <div className="w-full max-w-md space-y-4 rounded-xl border border-white/15 bg-neutral-900 p-5 sm:p-6">
                            <Camera className="mx-auto size-9 text-amber-400" aria-hidden="true" />
                            <p className="text-sm leading-relaxed text-white/90">{cameraError}</p>
                            <div className="flex flex-wrap justify-center gap-2.5 pt-2">
                                <Button
                                    type="button"
                                    onClick={() => {
                                        onClose();
                                        onFallbackNativeCamera();
                                    }}
                                    className="min-h-11 bg-emerald-600 text-white hover:bg-emerald-500"
                                >
                                    Use Device Camera Instead
                                </Button>
                                <Button
                                    type="button"
                                    variant="outline"
                                    onClick={onClose}
                                    className="min-h-11 border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white"
                                >
                                    Cancel
                                </Button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Live Video + Real-Time Filter + Corner Framing Guides + Live Document Polygon */}
                        <div className="relative flex min-h-0 flex-1 items-center justify-center overflow-hidden bg-black p-2">
                            <div
                                aria-live="polite"
                                className={`pointer-events-none absolute top-3 left-1/2 z-20 max-w-[calc(100vw-2rem)] -translate-x-1/2 truncate rounded-full border px-3.5 py-1.5 text-center text-xs font-medium backdrop-blur-md transition-colors ${
                                    isDetected
                                        ? 'border-emerald-400/70 bg-emerald-950/80 text-emerald-200'
                                        : 'border-white/20 bg-black/65 text-white/85'
                                }`}
                            >
                                {startingCamera ? 'Starting camera…' : statusLabel}
                            </div>

                            {startingCamera && (
                                <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/60">
                                    <Loader2 className="size-8 animate-spin text-emerald-400" aria-hidden="true" />
                                </div>
                            )}

                            <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                                <video
                                    ref={videoRef}
                                    autoPlay
                                    playsInline
                                    muted
                                    style={{ filter: activeFilterConfig.videoFilter }}
                                    className="block max-h-[calc(100dvh-216px)] max-w-full h-auto w-auto rounded-lg transition-[filter] duration-150"
                                />

                                <svg
                                    viewBox="0 0 100 100"
                                    preserveAspectRatio="none"
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 size-full rounded-lg"
                                >
                                    {liveCorners ? (
                                        <>
                                            <defs>
                                                <mask id={maskId}>
                                                    <rect width="100" height="100" fill="white" />
                                                    <polygon points={polygonPoints} fill="black" />
                                                </mask>
                                            </defs>
                                            <rect
                                                width="100"
                                                height="100"
                                                fill="rgba(0, 0, 0, 0.35)"
                                                mask={`url(#${maskId})`}
                                            />
                                            <polygon
                                                points={polygonPoints}
                                                fill="rgba(16, 185, 129, 0.14)"
                                                stroke="#34d399"
                                                strokeWidth="2.5"
                                                strokeLinejoin="round"
                                                vectorEffect="non-scaling-stroke"
                                            />
                                        </>
                                    ) : (
                                        <g
                                            fill="none"
                                            stroke="rgba(255, 255, 255, 0.45)"
                                            strokeWidth="2"
                                            strokeLinecap="round"
                                            vectorEffect="non-scaling-stroke"
                                        >
                                            <path d="M 10 18 L 10 10 L 18 10" />
                                            <path d="M 82 10 L 90 10 L 90 18" />
                                            <path d="M 90 82 L 90 90 L 82 90" />
                                            <path d="M 18 90 L 10 90 L 10 82" />
                                        </g>
                                    )}
                                </svg>

                                {liveCorners?.map((pt, idx) => (
                                    <span
                                        key={idx}
                                        aria-hidden="true"
                                        style={{ left: `${pt.x * 100}%`, top: `${pt.y * 100}%` }}
                                        className="pointer-events-none absolute size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white bg-emerald-400 shadow"
                                    />
                                ))}
                            </div>
                        </div>

                        {/* Bottom Filter Strip + Manual Shutter Bar */}
                        <div className="shrink-0 space-y-3 border-t border-white/10 bg-neutral-950 px-3 pt-3 pb-[max(0.9rem,env(safe-area-inset-bottom))] sm:px-4">
                            <div
                                role="radiogroup"
                                aria-label="Camera filter"
                                className="mx-auto flex w-full max-w-xs items-center justify-center gap-1.5"
                            >
                                {CAMERA_FILTERS.map((f) => {
                                    const selected = activeFilter === f.value;
                                    return (
                                        <button
                                            key={f.value}
                                            type="button"
                                            role="radio"
                                            aria-checked={selected}
                                            onClick={() => handleFilterChange(f.value)}
                                            className={`min-h-8 flex-1 truncate rounded-full border px-2.5 text-xs font-medium transition-colors ${
                                                selected
                                                    ? 'border-emerald-400 bg-emerald-500/20 text-emerald-200'
                                                    : 'border-white/15 bg-white/5 text-white/75 hover:bg-white/10'
                                            }`}
                                        >
                                            {f.label}
                                        </button>
                                    );
                                })}
                            </div>

                            <div className="flex items-center justify-center">
                                <button
                                    type="button"
                                    onClick={() => void captureCurrentFrame()}
                                    disabled={startingCamera}
                                    aria-label="Capture document photo"
                                    className="flex size-16 items-center justify-center rounded-full border-4 border-white bg-white/15 transition-transform active:scale-95 disabled:opacity-50"
                                >
                                    <span
                                        className={`size-12 rounded-full transition-colors ${
                                            isDetected ? 'bg-emerald-400' : 'bg-white'
                                        }`}
                                    />
                                </button>
                            </div>
                        </div>
                    </>
                )}
            </div>
        </dialog>
    );
}
