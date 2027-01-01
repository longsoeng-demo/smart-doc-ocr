import { SmartCropOverlay } from '@/components/smart-crop-overlay';
import { Button } from '@/components/ui/button';
import {
    DEFAULT_INSET_CORNERS,
    detectDocumentCorners,
    detectDocumentCornersFromVideo,
    loadImageElement,
    maxCornerDrift,
    smoothQuadCorners,
    type EnhancementMode,
    type QuadCorners,
    warpAndEnhanceDocument,
} from '@/lib/smart-crop';
import {
    Camera,
    Check,
    Flashlight,
    FlashlightOff,
    Loader2,
    RefreshCw,
    RotateCcw,
    Sparkles,
    X,
} from 'lucide-react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';

export interface CapturedDocumentPayload {
    originalFile: File;
    croppedBlob: Blob;
    croppedDataUrl: string;
    corners: QuadCorners;
    detected: boolean;
}

interface LiveCameraScannerProps {
    open: boolean;
    enhancement: EnhancementMode;
    onClose: () => void;
    onConfirmCapture: (payload: CapturedDocumentPayload) => void;
    onFallbackNativeCamera: () => void;
}

interface ReviewState {
    originalFile: File;
    originalDataUrl: string;
    corners: QuadCorners;
    croppedDataUrl: string;
    croppedBlob: Blob;
    detected: boolean;
}

const AUTO_CAPTURE_TARGET_FRAMES = 11; // ~1.1s at 10 FPS

export function LiveCameraScanner({
    open,
    enhancement,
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
    const stableFramesRef = useRef<number>(0);
    const captureLockRef = useRef<boolean>(false);

    const titleId = useId();
    const maskId = useId();

    const [facingMode, setFacingMode] = useState<'environment' | 'user'>('environment');
    const [autoCapture, setAutoCapture] = useState<boolean>(true);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [startingCamera, setStartingCamera] = useState<boolean>(false);
    const [torchSupported, setTorchSupported] = useState<boolean>(false);
    const [torchOn, setTorchOn] = useState<boolean>(false);

    // Real-time detection HUD state
    const [liveCorners, setLiveCorners] = useState<QuadCorners | null>(null);
    const [isDetected, setIsDetected] = useState<boolean>(false);
    const [stabilityProgress, setStabilityProgress] = useState<number>(0);

    // Post-capture review state
    const [review, setReview] = useState<ReviewState | null>(null);
    const [updatingPreview, setUpdatingPreview] = useState<boolean>(false);

    const stopStream = useCallback(() => {
        if (rafRef.current !== null) {
            cancelAnimationFrame(rafRef.current);
            rafRef.current = null;
        }
        if (streamRef.current) {
            streamRef.current.getTracks().forEach((track) => track.stop());
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setTorchOn(false);
        setTorchSupported(false);
    }, []);

    const captureCurrentFrame = useCallback(async () => {
        const video = videoRef.current;
        if (!video || !video.videoWidth || !video.videoHeight || captureLockRef.current) return;
        captureLockRef.current = true;

        try {
            const fullCanvas = document.createElement('canvas');
            fullCanvas.width = video.videoWidth;
            fullCanvas.height = video.videoHeight;
            const ctx = fullCanvas.getContext('2d');
            if (!ctx) {
                captureLockRef.current = false;
                return;
            }
            ctx.drawImage(video, 0, 0, fullCanvas.width, fullCanvas.height);

            const originalDataUrl = fullCanvas.toDataURL('image/jpeg', 0.93);
            const originalBlob = await new Promise<Blob>((resolve, reject) => {
                fullCanvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Capture failed'))), 'image/jpeg', 0.93);
            });
            const originalFile = new File([originalBlob], `camera-scan-${Date.now()}.jpg`, { type: 'image/jpeg' });

            // Pause live camera while reviewing
            stopStream();

            const img = await loadImageElement(originalDataUrl);
            const highResDetection = detectDocumentCorners(img, 420);
            const chosenCorners =
                highResDetection.detected && highResDetection.score >= 0.35
                    ? highResDetection.corners
                    : (smoothedCornersRef.current ?? highResDetection.corners ?? DEFAULT_INSET_CORNERS);

            const warped = await warpAndEnhanceDocument(img, chosenCorners, enhancement);

            setReview({
                originalFile,
                originalDataUrl,
                corners: chosenCorners,
                croppedDataUrl: warped.dataUrl,
                croppedBlob: warped.blob,
                detected: highResDetection.detected || smoothedCornersRef.current !== null,
            });
        } catch {
            setCameraError('Could not capture photo from camera. Please try again.');
        } finally {
            captureLockRef.current = false;
        }
    }, [enhancement, stopStream]);

    const startCamera = useCallback(
        async (mode: 'environment' | 'user') => {
            stopStream();
            setCameraError(null);
            setLiveCorners(null);
            setIsDetected(false);
            setStabilityProgress(0);
            smoothedCornersRef.current = null;
            stableFramesRef.current = 0;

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
                        width: { ideal: 1920 },
                        height: { ideal: 1080 },
                    },
                    audio: false,
                });

                streamRef.current = stream;

                // Check torch capability where supported (Android Chrome, etc.)
                const videoTrack = stream.getVideoTracks()[0];
                if (videoTrack && typeof videoTrack.getCapabilities === 'function') {
                    const caps = videoTrack.getCapabilities() as MediaTrackCapabilities & { torch?: boolean };
                    setTorchSupported(Boolean(caps.torch));
                }

                if (videoRef.current) {
                    videoRef.current.srcObject = stream;
                    await videoRef.current.play();
                }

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
                            const prev = smoothedCornersRef.current;
                            const smoothed = smoothQuadCorners(prev, det.corners, 0.38);
                            const drift = prev ? maxCornerDrift(prev, smoothed) : 1;
                            smoothedCornersRef.current = smoothed;
                            setLiveCorners(smoothed);
                            setIsDetected(true);

                            if (drift < 0.028) {
                                stableFramesRef.current = Math.min(
                                    AUTO_CAPTURE_TARGET_FRAMES,
                                    stableFramesRef.current + 1,
                                );
                            } else {
                                stableFramesRef.current = Math.max(0, stableFramesRef.current - 2);
                            }

                            const progress = stableFramesRef.current / AUTO_CAPTURE_TARGET_FRAMES;
                            setStabilityProgress(progress);

                            if (autoCapture && stableFramesRef.current >= AUTO_CAPTURE_TARGET_FRAMES) {
                                void captureCurrentFrame();
                                return;
                            }
                        } else {
                            stableFramesRef.current = Math.max(0, stableFramesRef.current - 2);
                            setStabilityProgress(stableFramesRef.current / AUTO_CAPTURE_TARGET_FRAMES);
                            if (stableFramesRef.current === 0) {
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
        [autoCapture, captureCurrentFrame, stopStream],
    );

    // Sync dialog open/close + start/stop camera lifecycle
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
        try {
            const next = !torchOn;
            await track.applyConstraints({
                advanced: [{ torch: next } as MediaTrackConstraintSet],
            });
            setTorchOn(next);
        } catch {
            // Torch toggle unsupported on this device
        }
    };

    const handleRetake = () => {
        setReview(null);
        void startCamera(facingMode);
    };

    // Debounced preview update when user adjusts corners during review
    const handleAdjustCorners = (nextCorners: QuadCorners) => {
        if (!review) return;
        setReview((prev) => (prev ? { ...prev, corners: nextCorners } : null));
    };

    const handleRefreshPreview = async () => {
        if (!review) return;
        setUpdatingPreview(true);
        try {
            const img = await loadImageElement(review.originalDataUrl);
            const warped = await warpAndEnhanceDocument(img, review.corners, enhancement);
            setReview((prev) =>
                prev
                    ? {
                          ...prev,
                          croppedDataUrl: warped.dataUrl,
                          croppedBlob: warped.blob,
                      }
                    : null,
            );
        } finally {
            setUpdatingPreview(false);
        }
    };

    const handleConfirm = async () => {
        if (!review) return;
        setUpdatingPreview(true);
        try {
            const img = await loadImageElement(review.originalDataUrl);
            const warped = await warpAndEnhanceDocument(img, review.corners, enhancement);
            onConfirmCapture({
                originalFile: review.originalFile,
                croppedBlob: warped.blob,
                croppedDataUrl: warped.dataUrl,
                corners: review.corners,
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

    const statusLabel = isDetected
        ? stabilityProgress >= 0.55
            ? autoCapture
                ? 'Hold steady — auto-capturing…'
                : 'Document locked — tap Capture'
            : 'Document detected — hold steady'
        : 'Align document inside the camera view';

    return (
        <dialog
            ref={dialogRef}
            aria-labelledby={titleId}
            className="bg-neutral-950 text-white m-0 h-dvh max-h-dvh w-screen max-w-none overflow-hidden border-0 p-0"
        >
            <div className="flex h-full flex-col">
                {/* Top Header */}
                <div className="flex items-center justify-between gap-2 border-b border-white/10 bg-neutral-950/90 px-4 py-3">
                    <div className="flex items-center gap-2">
                        <Camera className="size-4 text-emerald-400" aria-hidden="true" />
                        <h1 id={titleId} className="text-sm font-semibold tracking-tight">
                            {review ? 'Review Smart Crop' : 'Live Document Scanner'}
                        </h1>
                    </div>

                    <div className="flex items-center gap-2">
                        {!review && !cameraError && (
                            <>
                                <button
                                    type="button"
                                    onClick={() => setAutoCapture((v) => !v)}
                                    aria-pressed={autoCapture}
                                    className={`inline-flex min-h-9 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors ${
                                        autoCapture
                                            ? 'border-emerald-400/60 bg-emerald-500/20 text-emerald-200'
                                            : 'border-white/20 bg-white/5 text-white/75'
                                    }`}
                                >
                                    <Sparkles className="size-3.5" aria-hidden="true" />
                                    Auto: {autoCapture ? 'On' : 'Off'}
                                </button>

                                {torchSupported && (
                                    <button
                                        type="button"
                                        onClick={() => void handleToggleTorch()}
                                        aria-label={torchOn ? 'Turn off flashlight' : 'Turn on flashlight'}
                                        aria-pressed={torchOn}
                                        className="flex size-9 items-center justify-center rounded-full border border-white/20 bg-white/10 text-white hover:bg-white/20"
                                    >
                                        {torchOn ? (
                                            <Flashlight className="size-4 text-amber-300" aria-hidden="true" />
                                        ) : (
                                            <FlashlightOff className="size-4" aria-hidden="true" />
                                        )}
                                    </button>
                                )}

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

                {/* Main Body: Live Viewfinder OR Post-Capture Review */}
                {review ? (
                    <div className="flex flex-1 flex-col overflow-y-auto bg-neutral-950 p-4">
                        <div className="mx-auto grid w-full max-w-4xl flex-1 items-start gap-4 md:grid-cols-2">
                            <div className="space-y-2">
                                <p className="text-xs font-medium text-white/75">
                                    1. Drag any green corner to fine-tune (optional)
                                </p>
                                <SmartCropOverlay
                                    imageUrl={review.originalDataUrl}
                                    alt="Captured photo with adjustable crop corners"
                                    corners={review.corners}
                                    editable
                                    onChange={handleAdjustCorners}
                                />
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    onClick={() => void handleRefreshPreview()}
                                    disabled={updatingPreview}
                                    className="w-full"
                                >
                                    {updatingPreview ? (
                                        <Loader2 className="mr-1.5 size-3.5 animate-spin" aria-hidden="true" />
                                    ) : null}
                                    Update Cropped Preview
                                </Button>
                            </div>

                            <div className="space-y-2">
                                <p className="text-xs font-medium text-emerald-300">2. Auto-Cropped Result</p>
                                <div className="flex min-h-[260px] items-center justify-center rounded-lg border border-white/15 bg-neutral-900 p-3">
                                    <img
                                        src={review.croppedDataUrl}
                                        alt="Straightened document preview"
                                        className="max-h-[420px] w-auto rounded bg-white object-contain shadow-lg"
                                    />
                                </div>
                            </div>
                        </div>

                        <div className="mx-auto mt-5 flex w-full max-w-4xl flex-wrap items-center justify-between gap-3 border-t border-white/10 pt-4">
                            <Button
                                type="button"
                                variant="outline"
                                onClick={handleRetake}
                                disabled={updatingPreview}
                                className="min-h-11 gap-2 border-white/25 bg-transparent text-white hover:bg-white/10 hover:text-white"
                            >
                                <RotateCcw className="size-4" aria-hidden="true" />
                                Retake
                            </Button>

                            <Button
                                type="button"
                                onClick={() => void handleConfirm()}
                                disabled={updatingPreview}
                                className="min-h-11 gap-2 bg-emerald-600 px-6 text-white hover:bg-emerald-500"
                            >
                                {updatingPreview ? (
                                    <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                                ) : (
                                    <Check className="size-4" aria-hidden="true" />
                                )}
                                Use Crop &amp; Run OCR
                            </Button>
                        </div>
                    </div>
                ) : cameraError ? (
                    <div className="flex flex-1 flex-col items-center justify-center p-6 text-center">
                        <div className="max-w-md space-y-4 rounded-xl border border-white/15 bg-neutral-900 p-6">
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
                        {/* Live Video + Real-Time Green Document Quadrilateral */}
                        <div className="relative flex flex-1 items-center justify-center overflow-hidden bg-black p-2">
                            {/* Floating Live Status Pill */}
                            <div
                                aria-live="polite"
                                className={`pointer-events-none absolute top-4 left-1/2 z-20 -translate-x-1/2 rounded-full border px-3.5 py-1.5 text-xs font-medium whitespace-nowrap backdrop-blur-md transition-colors ${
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

                            {/* Tight wrapper matching exact rendered video frame for 1:1 SVG alignment */}
                            <div className="relative inline-flex max-h-full max-w-full items-center justify-center">
                                <video
                                    ref={videoRef}
                                    autoPlay
                                    playsInline
                                    muted
                                    className="block max-h-[calc(100dvh-168px)] max-w-full h-auto w-auto rounded-lg"
                                />

                                {/* Real-time Auto-Crop Polygon Overlay */}
                                <svg
                                    viewBox="0 0 100 100"
                                    preserveAspectRatio="none"
                                    aria-hidden="true"
                                    className="pointer-events-none absolute inset-0 size-full rounded-lg"
                                >
                                    {liveCorners && (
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

                        {/* Bottom Shutter Bar */}
                        <div className="flex items-center justify-center gap-6 border-t border-white/10 bg-neutral-950 px-4 py-4">
                            <div className="relative flex items-center justify-center">
                                {/* Auto-capture circular progress ring */}
                                {autoCapture && isDetected && (
                                    <svg
                                        className="pointer-events-none absolute size-[76px] -rotate-90"
                                        viewBox="0 0 76 76"
                                        aria-hidden="true"
                                    >
                                        <circle
                                            cx="38"
                                            cy="38"
                                            r="34"
                                            fill="none"
                                            stroke="rgba(255,255,255,0.18)"
                                            strokeWidth="3.5"
                                        />
                                        <circle
                                            cx="38"
                                            cy="38"
                                            r="34"
                                            fill="none"
                                            stroke="#34d399"
                                            strokeWidth="3.5"
                                            strokeLinecap="round"
                                            strokeDasharray={2 * Math.PI * 34}
                                            strokeDashoffset={2 * Math.PI * 34 * (1 - stabilityProgress)}
                                        />
                                    </svg>
                                )}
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
