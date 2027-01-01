import { type NormalizedPoint, type QuadCorners } from '@/lib/smart-crop';
import { useCallback, useId, useRef, useState } from 'react';

interface SmartCropOverlayProps {
    imageUrl: string;
    alt: string;
    corners: QuadCorners;
    editable?: boolean;
    imageClassName?: string;
    onChange?: (corners: QuadCorners) => void;
    onCommit?: (corners: QuadCorners) => void;
}

const CORNER_LABELS = ['Top-left corner', 'Top-right corner', 'Bottom-right corner', 'Bottom-left corner'] as const;

export function SmartCropOverlay({
    imageUrl,
    alt,
    corners,
    editable = false,
    imageClassName = 'max-h-[420px]',
    onChange,
    onCommit,
}: SmartCropOverlayProps) {
    const frameRef = useRef<HTMLDivElement>(null);
    const latestCornersRef = useRef<QuadCorners>(corners);
    latestCornersRef.current = corners;

    const maskId = useId();
    const [draggingIndex, setDraggingIndex] = useState<number | null>(null);

    const updateCornerFromPointer = useCallback(
        (index: number, clientX: number, clientY: number) => {
            if (!frameRef.current || !onChange) return;
            const rect = frameRef.current.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;

            const nx = Math.min(0.99, Math.max(0.01, (clientX - rect.left) / rect.width));
            const ny = Math.min(0.99, Math.max(0.01, (clientY - rect.top) / rect.height));

            const next = latestCornersRef.current.map((pt, idx) => (idx === index ? { x: nx, y: ny } : pt)) as QuadCorners;
            latestCornersRef.current = next;
            onChange(next);
        },
        [onChange],
    );

    const handlePointerDown = (index: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
        if (!editable) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        setDraggingIndex(index);
        updateCornerFromPointer(index, e.clientX, e.clientY);
    };

    const handlePointerMove = (index: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
        if (!editable || draggingIndex !== index) return;
        updateCornerFromPointer(index, e.clientX, e.clientY);
    };

    const handlePointerUp = () => {
        if (draggingIndex !== null) {
            setDraggingIndex(null);
            onCommit?.(latestCornersRef.current);
        }
    };

    const handleKeyDown = (index: number) => (e: React.KeyboardEvent<HTMLButtonElement>) => {
        if (!editable || !onChange) return;
        const step = e.shiftKey ? 0.03 : 0.008;
        let dx = 0;
        let dy = 0;
        if (e.key === 'ArrowLeft') dx = -step;
        else if (e.key === 'ArrowRight') dx = step;
        else if (e.key === 'ArrowUp') dy = -step;
        else if (e.key === 'ArrowDown') dy = step;
        else return;

        e.preventDefault();
        const pt: NormalizedPoint = corners[index];
        const next = corners.map((c, idx) =>
            idx === index
                ? {
                      x: Math.min(0.99, Math.max(0.01, pt.x + dx)),
                      y: Math.min(0.99, Math.max(0.01, pt.y + dy)),
                  }
                : c,
        ) as QuadCorners;
        latestCornersRef.current = next;
        onChange(next);
        onCommit?.(next);
    };

    const polygonPoints = corners.map((p) => `${(p.x * 100).toFixed(2)},${(p.y * 100).toFixed(2)}`).join(' ');

    return (
        <div className="flex w-full items-center justify-center overflow-hidden rounded-lg bg-neutral-950/90 p-2 select-none">
            <div ref={frameRef} className="relative inline-block max-w-full">
                <img src={imageUrl} alt={alt} className={`block h-auto w-auto max-w-full rounded ${imageClassName}`} draggable={false} />

                <svg
                    viewBox="0 0 100 100"
                    preserveAspectRatio="none"
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-0 size-full rounded"
                >
                    <defs>
                        <mask id={maskId}>
                            <rect width="100" height="100" fill="white" />
                            <polygon points={polygonPoints} fill="black" />
                        </mask>
                    </defs>
                    <rect width="100" height="100" fill="rgba(10, 18, 22, 0.52)" mask={`url(#${maskId})`} />
                    <polygon
                        points={polygonPoints}
                        fill="rgba(16, 185, 129, 0.08)"
                        stroke="#10b981"
                        strokeWidth="2"
                        vectorEffect="non-scaling-stroke"
                    />
                </svg>

                {corners.map((corner, index) =>
                    editable ? (
                        <button
                            key={CORNER_LABELS[index]}
                            type="button"
                            aria-label={`${CORNER_LABELS[index]} (drag or use arrow keys to adjust)`}
                            onPointerDown={handlePointerDown(index)}
                            onPointerMove={handlePointerMove(index)}
                            onPointerUp={handlePointerUp}
                            onPointerCancel={handlePointerUp}
                            onKeyDown={handleKeyDown(index)}
                            style={{
                                left: `${corner.x * 100}%`,
                                top: `${corner.y * 100}%`,
                                touchAction: 'none',
                            }}
                            className="absolute z-10 flex size-11 -translate-x-1/2 -translate-y-1/2 cursor-grab items-center justify-center rounded-full focus-visible:ring-2 focus-visible:ring-emerald-400 active:cursor-grabbing"
                        >
                            <span
                                className={`flex items-center justify-center rounded-full border-2 border-white transition-transform ${
                                    draggingIndex === index
                                        ? 'size-7 scale-110 bg-emerald-500/40 ring-2 ring-emerald-300'
                                        : 'size-5 bg-emerald-500 shadow-md hover:scale-125'
                                }`}
                            >
                                <span className="size-1.5 rounded-full bg-white" />
                            </span>
                        </button>
                    ) : (
                        <span
                            key={CORNER_LABELS[index]}
                            aria-hidden="true"
                            style={{
                                left: `${corner.x * 100}%`,
                                top: `${corner.y * 100}%`,
                            }}
                            className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white bg-emerald-400 shadow"
                        />
                    ),
                )}
            </div>
        </div>
    );
}
