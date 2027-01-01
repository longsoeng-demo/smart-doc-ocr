export interface NormalizedPoint {
    /** Normalized X coordinate in [0, 1] relative to image width */
    x: number;
    /** Normalized Y coordinate in [0, 1] relative to image height */
    y: number;
}

export type QuadCorners = [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint];

export type EnhancementMode = 'enhance' | 'original' | 'bw';

export type ImageOutputPreset = 'balanced' | 'compact' | 'lossless';

export interface ImageOutputPresetConfig {
    value: ImageOutputPreset;
    label: string;
    hint: string;
    mimeType: 'image/jpeg' | 'image/png';
    extension: 'jpg' | 'png';
    quality: number;
    maxOutputDim: number;
}

export const IMAGE_OUTPUT_PRESETS: Record<ImageOutputPreset, ImageOutputPresetConfig> = {
    balanced: {
        value: 'balanced',
        label: 'Balanced JPG',
        hint: 'Sharp text · small size',
        mimeType: 'image/jpeg',
        extension: 'jpg',
        quality: 0.85,
        maxOutputDim: 2000,
    },
    compact: {
        value: 'compact',
        label: 'Compact JPG',
        hint: 'Smallest file · fast upload',
        mimeType: 'image/jpeg',
        extension: 'jpg',
        quality: 0.68,
        maxOutputDim: 1600,
    },
    lossless: {
        value: 'lossless',
        label: 'Lossless PNG',
        hint: 'Full pixel quality · larger',
        mimeType: 'image/png',
        extension: 'png',
        quality: 0.95,
        maxOutputDim: 2000,
    },
};

export function formatBytes(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes < 0) return '0 B';
    if (bytes < 1024) return `${Math.round(bytes)} B`;
    if (bytes < 1024 * 1024) {
        const kb = bytes / 1024;
        return `${kb >= 100 ? Math.round(kb) : Number(kb.toFixed(1))} KB`;
    }
    return `${Number((bytes / (1024 * 1024)).toFixed(2))} MB`;
}

export interface SmartCropDetection {
    corners: QuadCorners;
    detected: boolean;
    /** Quality score in [0, 1] reflecting edge alignment and geometry */
    score: number;
    coverageRatio: number;
}

export interface SmartCropResult {
    blob: Blob;
    dataUrl: string;
    mimeType: 'image/jpeg' | 'image/png';
    extension: 'jpg' | 'png';
    byteSize: number;
    width: number;
    height: number;
    corners: QuadCorners;
    detected: boolean;
    coverageRatio: number;
}

export const DEFAULT_INSET_CORNERS: QuadCorners = [
    { x: 0.06, y: 0.06 },
    { x: 0.94, y: 0.06 },
    { x: 0.94, y: 0.94 },
    { x: 0.06, y: 0.94 },
];

/**
 * Load a File, Blob, or image URL into an HTMLImageElement.
 */
export function loadImageElement(source: File | Blob | string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        const isObjectUrl = typeof source !== 'string';
        const url = isObjectUrl ? URL.createObjectURL(source) : source;

        img.onload = () => {
            if (isObjectUrl) {
                URL.revokeObjectURL(url);
            }
            resolve(img);
        };
        img.onerror = () => {
            if (isObjectUrl) {
                URL.revokeObjectURL(url);
            }
            reject(new Error('Could not decode image. Please try a JPG, PNG, or WebP photo.'));
        };
        img.src = url;
    });
}

/**
 * Automatically detect the 4 corners of a document from an HTMLImageElement.
 */
export function detectDocumentCorners(img: HTMLImageElement, maxDim = 400): SmartCropDetection {
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(40, Math.round(img.naturalWidth * scale));
    const h = Math.max(40, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
        return { corners: DEFAULT_INSET_CORNERS, detected: false, score: 0, coverageRatio: 0.78 };
    }

    ctx.drawImage(img, 0, 0, w, h);
    return detectDocumentCornersFromImageData(ctx.getImageData(0, 0, w, h));
}

/**
 * Fast real-time detection directly from a live <video> element using a reusable
 * offscreen canvas (avoids per-frame DOM allocations for smooth 10-15 FPS live preview).
 */
export function detectDocumentCornersFromVideo(
    video: HTMLVideoElement,
    workCanvas: HTMLCanvasElement,
    maxDim = 260,
): SmartCropDetection {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) {
        return { corners: DEFAULT_INSET_CORNERS, detected: false, score: 0, coverageRatio: 0 };
    }

    const scale = Math.min(1, maxDim / Math.max(vw, vh));
    const w = Math.max(40, Math.round(vw * scale));
    const h = Math.max(40, Math.round(vh * scale));

    if (workCanvas.width !== w || workCanvas.height !== h) {
        workCanvas.width = w;
        workCanvas.height = h;
    }

    const ctx = workCanvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
        return { corners: DEFAULT_INSET_CORNERS, detected: false, score: 0, coverageRatio: 0 };
    }

    ctx.drawImage(video, 0, 0, w, h);
    return detectDocumentCornersFromImageData(ctx.getImageData(0, 0, w, h));
}

/**
 * Multi-strategy document corner detector tuned for real-world camera photos
 * (uneven lighting, shadows, textured desks, light/dark backgrounds).
 *
 * Generates candidate quadrilaterals via 3 complementary segmentation passes
 * (background color-distance, bright low-saturation paper sheet, and Sobel edge
 * contrast), then scores each candidate by actual Sobel edge alignment along
 * all 4 borders, corner angle regularity, and interior/exterior contrast.
 */
export function detectDocumentCornersFromImageData(imageData: ImageData): SmartCropDetection {
    const { width: w, height: h, data } = imageData;
    const total = w * h;

    // 1. Precompute grayscale, saturation, and smoothed Sobel gradient magnitude
    const gray = new Uint8Array(total);
    const sat = new Float32Array(total);
    let lumSum = 0;

    for (let i = 0; i < total; i++) {
        const p = i * 4;
        const r = data[p];
        const g = data[p + 1];
        const b = data[p + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        gray[i] = Math.round(lum);
        lumSum += lum;
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        sat[i] = maxC > 0 ? (maxC - minC) / maxC : 0;
    }

    const blurred = boxBlur3x3(gray, w, h);
    const gradMag = computeSobelMagnitude(blurred, w, h);

    // 2. Model background color from outer 4% border ring (using median-like trimmed mean)
    const borderMarginX = Math.max(3, Math.round(w * 0.04));
    const borderMarginY = Math.max(3, Math.round(h * 0.04));
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgCount = 0;

    for (let y = 0; y < h; y++) {
        const isYBorder = y < borderMarginY || y >= h - borderMarginY;
        for (let x = 0; x < w; x++) {
            if (!isYBorder && x >= borderMarginX && x < w - borderMarginX) continue;
            const idx = (y * w + x) * 4;
            bgR += data[idx];
            bgG += data[idx + 1];
            bgB += data[idx + 2];
            bgCount++;
        }
    }
    bgR /= Math.max(1, bgCount);
    bgG /= Math.max(1, bgCount);
    bgB /= Math.max(1, bgCount);
    const bgLum = 0.299 * bgR + 0.587 * bgG + 0.114 * bgB;
    const avgLum = lumSum / total;

    const candidates: Array<QuadCorners> = [];

    // --- Strategy A: Border-color distance + bright-paper likelihood (Otsu) ---
    {
        const scores = new Uint8Array(total);
        const hist = new Uint32Array(256);
        for (let i = 0; i < total; i++) {
            const p = i * 4;
            const dist = Math.hypot(data[p] - bgR, data[p + 1] - bgG, data[p + 2] - bgB);
            const paperBoost = bgLum < 185 && gray[i] > bgLum + 20 && sat[i] < 0.3 ? 40 : 0;
            const s = Math.min(255, Math.round(dist * 0.85 + paperBoost));
            scores[i] = s;
            hist[s]++;
        }
        const th = Math.max(26, computeOtsuThreshold(hist, total));
        const mask = new Uint8Array(total);
        for (let i = 0; i < total; i++) mask[i] = scores[i] >= th ? 1 : 0;
        const quad = extractQuadFromMask(mask, w, h);
        if (quad) candidates.push(quad);
    }

    // --- Strategy B: Adaptive Local Paper Whiteness (handles uneven shadows & glare) ---
    {
        const integral = buildIntegralImage(blurred, w, h);
        const radius = Math.max(14, Math.round(Math.min(w, h) * 0.16));
        const mask = new Uint8Array(total);
        const paperMinLum = Math.max(75, Math.min(185, avgLum * 0.88));

        for (let y = 0; y < h; y++) {
            const y1 = Math.max(0, y - radius);
            const y2 = Math.min(h - 1, y + radius);
            for (let x = 0; x < w; x++) {
                const x1 = Math.max(0, x - radius);
                const x2 = Math.min(w - 1, x + radius);
                const localMean = queryIntegralMean(integral, w, x1, y1, x2, y2);
                const i = y * w + x;
                const isBrightLocal = blurred[i] >= localMean - 6 && blurred[i] >= paperMinLum;
                const isLowSat = sat[i] < 0.28;
                mask[i] = isBrightLocal && isLowSat ? 1 : 0;
            }
        }
        const quad = extractQuadFromMask(mask, w, h);
        if (quad) candidates.push(quad);
    }

    // --- Strategy C: Global Otsu on grayscale (clean white sheet on darker surface) ---
    {
        const hist = new Uint32Array(256);
        for (let i = 0; i < total; i++) hist[blurred[i]]++;
        const otsu = computeOtsuThreshold(hist, total);
        const mask = new Uint8Array(total);
        for (let i = 0; i < total; i++) {
            mask[i] = blurred[i] >= otsu && sat[i] < 0.38 ? 1 : 0;
        }
        const quad = extractQuadFromMask(mask, w, h);
        if (quad) candidates.push(quad);
    }

    // --- Strategy D: Sobel Edge Envelope (handles colored documents / light desks) ---
    {
        const edgeQuad = detectViaEdges(gradMag, w, h);
        if (edgeQuad) candidates.push(edgeQuad);
    }

    // 3. Score all candidates against real Sobel edge alignment + geometric regularity
    let bestQuad: QuadCorners | null = null;
    let bestScore = -1;

    for (const quad of candidates) {
        const s = scoreDocumentQuad(quad, gradMag, blurred, w, h);
        if (s > bestScore) {
            bestScore = s;
            bestQuad = quad;
        }
    }

    if (bestQuad && bestScore >= 0.28) {
        return {
            corners: bestQuad,
            detected: true,
            score: Math.min(1, bestScore),
            coverageRatio: computeNormalizedQuadArea(bestQuad),
        };
    }

    return {
        corners: DEFAULT_INSET_CORNERS,
        detected: false,
        score: Math.max(0, bestScore),
        coverageRatio: computeNormalizedQuadArea(DEFAULT_INSET_CORNERS),
    };
}

/**
 * Smoothly blend two sets of 4 corners using Exponential Moving Average (EMA)
 * to eliminate frame-to-frame jitter in the live camera viewfinder.
 */
export function smoothQuadCorners(prev: QuadCorners | null, next: QuadCorners, alpha = 0.35): QuadCorners {
    if (!prev) return next;
    return [0, 1, 2, 3].map((i) => ({
        x: prev[i].x + (next[i].x - prev[i].x) * alpha,
        y: prev[i].y + (next[i].y - prev[i].y) * alpha,
    })) as QuadCorners;
}

/**
 * Compute max corner displacement between two quads (used for auto-capture stability lock).
 */
export function maxCornerDrift(a: QuadCorners, b: QuadCorners): number {
    let maxD = 0;
    for (let i = 0; i < 4; i++) {
        const d = Math.hypot(a[i].x - b[i].x, a[i].y - b[i].y);
        if (d > maxD) maxD = d;
    }
    return maxD;
}

/**
 * Perspective-warp (rectify) the detected quadrilateral into a clean, flat
 * top-down document image and optionally enhance contrast for sharp OCR.
 */
export async function warpAndEnhanceDocument(
    img: HTMLImageElement,
    corners: QuadCorners,
    mode: EnhancementMode = 'enhance',
    rotationDegrees: 0 | 90 | 180 | 270 = 0,
    outputPreset: ImageOutputPreset = 'balanced',
): Promise<SmartCropResult> {
    const presetConfig = IMAGE_OUTPUT_PRESETS[outputPreset] ?? IMAGE_OUTPUT_PRESETS.balanced;
    const srcW = img.naturalWidth;
    const srcH = img.naturalHeight;

    const srcScale = Math.min(1, 3000 / Math.max(srcW, srcH));
    const workW = Math.max(1, Math.round(srcW * srcScale));
    const workH = Math.max(1, Math.round(srcH * srcScale));

    const srcCanvas = document.createElement('canvas');
    srcCanvas.width = workW;
    srcCanvas.height = workH;
    const srcCtx = srcCanvas.getContext('2d', { willReadFrequently: true });
    if (!srcCtx) {
        throw new Error('Browser canvas context unavailable.');
    }
    srcCtx.drawImage(img, 0, 0, workW, workH);
    const srcImageData = srcCtx.getImageData(0, 0, workW, workH);
    const srcPixels = srcImageData.data;

    const ordered = orderQuadCorners(
        corners.map((p) => ({
            x: clamp01(p.x) * (workW - 1),
            y: clamp01(p.y) * (workH - 1),
        })),
    );
    const [tl, tr, br, bl] = ordered;

    const widthTop = Math.hypot(tr.x - tl.x, tr.y - tl.y);
    const widthBottom = Math.hypot(br.x - bl.x, br.y - bl.y);
    const heightLeft = Math.hypot(bl.x - tl.x, bl.y - tl.y);
    const heightRight = Math.hypot(br.x - tr.x, br.y - tr.y);

    let dstW = Math.max(240, Math.round(Math.max(widthTop, widthBottom)));
    let dstH = Math.max(240, Math.round(Math.max(heightLeft, heightRight)));

    const maxOut = presetConfig.maxOutputDim;
    if (Math.max(dstW, dstH) > maxOut) {
        const s = maxOut / Math.max(dstW, dstH);
        dstW = Math.round(dstW * s);
        dstH = Math.round(dstH * s);
    }

    const H = solveHomography(
        [
            { x: 0, y: 0 },
            { x: dstW - 1, y: 0 },
            { x: dstW - 1, y: dstH - 1 },
            { x: 0, y: dstH - 1 },
        ],
        [tl, tr, br, bl],
    );

    const dstCanvas = document.createElement('canvas');
    dstCanvas.width = dstW;
    dstCanvas.height = dstH;
    const dstCtx = dstCanvas.getContext('2d', { willReadFrequently: true });
    if (!dstCtx) {
        throw new Error('Could not initialize destination canvas.');
    }

    const dstImageData = dstCtx.createImageData(dstW, dstH);
    const dstPixels = dstImageData.data;

    const [h0, h1, h2, h3, h4, h5, h6, h7] = H;

    for (let v = 0; v < dstH; v++) {
        const rowOffset = v * dstW;
        for (let u = 0; u < dstW; u++) {
            const denom = h6 * u + h7 * v + 1;
            const sx = (h0 * u + h1 * v + h2) / denom;
            const sy = (h3 * u + h4 * v + h5) / denom;

            const dstIdx = (rowOffset + u) * 4;

            if (sx < 0 || sx >= workW - 1 || sy < 0 || sy >= workH - 1) {
                const cx = Math.min(workW - 1, Math.max(0, Math.round(sx)));
                const cy = Math.min(workH - 1, Math.max(0, Math.round(sy)));
                const sIdx = (cy * workW + cx) * 4;
                dstPixels[dstIdx] = srcPixels[sIdx];
                dstPixels[dstIdx + 1] = srcPixels[sIdx + 1];
                dstPixels[dstIdx + 2] = srcPixels[sIdx + 2];
                dstPixels[dstIdx + 3] = 255;
                continue;
            }

            const x0 = Math.floor(sx);
            const y0 = Math.floor(sy);
            const fx = sx - x0;
            const fy = sy - y0;
            const invFx = 1 - fx;
            const invFy = 1 - fy;

            const w00 = invFx * invFy;
            const w10 = fx * invFy;
            const w01 = invFx * fy;
            const w11 = fx * fy;

            const i00 = (y0 * workW + x0) * 4;
            const i10 = i00 + 4;
            const i01 = i00 + workW * 4;
            const i11 = i01 + 4;

            dstPixels[dstIdx] = Math.round(
                srcPixels[i00] * w00 + srcPixels[i10] * w10 + srcPixels[i01] * w01 + srcPixels[i11] * w11,
            );
            dstPixels[dstIdx + 1] = Math.round(
                srcPixels[i00 + 1] * w00 +
                    srcPixels[i10 + 1] * w10 +
                    srcPixels[i01 + 1] * w01 +
                    srcPixels[i11 + 1] * w11,
            );
            dstPixels[dstIdx + 2] = Math.round(
                srcPixels[i00 + 2] * w00 +
                    srcPixels[i10 + 2] * w10 +
                    srcPixels[i01 + 2] * w01 +
                    srcPixels[i11 + 2] * w11,
            );
            dstPixels[dstIdx + 3] = 255;
        }
    }

    if (mode !== 'original') {
        applyDocumentEnhancement(dstPixels, dstW, dstH, mode);
    }

    dstCtx.putImageData(dstImageData, 0, 0);

    let outCanvas = dstCanvas;
    let outW = dstW;
    let outH = dstH;

    if (rotationDegrees !== 0) {
        const swap = rotationDegrees === 90 || rotationDegrees === 270;
        outW = swap ? dstH : dstW;
        outH = swap ? dstW : dstH;
        const rotCanvas = document.createElement('canvas');
        rotCanvas.width = outW;
        rotCanvas.height = outH;
        const rctx = rotCanvas.getContext('2d');
        if (rctx) {
            rctx.translate(outW / 2, outH / 2);
            rctx.rotate((rotationDegrees * Math.PI) / 180);
            rctx.drawImage(dstCanvas, -dstW / 2, -dstH / 2);
            outCanvas = rotCanvas;
        }
    }

    const blob = await new Promise<Blob>((resolve, reject) => {
        outCanvas.toBlob(
            (b) => {
                if (b) {
                    resolve(b);
                } else {
                    reject(new Error('Failed to encode cropped document image.'));
                }
            },
            presetConfig.mimeType,
            presetConfig.quality,
        );
    });

    const dataUrl = outCanvas.toDataURL(presetConfig.mimeType, presetConfig.quality);

    return {
        blob,
        dataUrl,
        mimeType: presetConfig.mimeType,
        extension: presetConfig.extension,
        byteSize: blob.size,
        width: outW,
        height: outH,
        corners,
        detected: true,
        coverageRatio: computeNormalizedQuadArea(corners),
    };
}

/**
 * Full automatic Smart Crop helper: loads image, auto-detects document corners,
 * warps perspective, and applies enhancement in one call.
 */
export async function autoSmartCrop(
    source: File | Blob | string,
    mode: EnhancementMode = 'enhance',
    outputPreset: ImageOutputPreset = 'balanced',
): Promise<SmartCropResult> {
    const img = await loadImageElement(source);
    const detection = detectDocumentCorners(img);
    const warped = await warpAndEnhanceDocument(img, detection.corners, mode, 0, outputPreset);
    return {
        ...warped,
        detected: detection.detected,
        coverageRatio: detection.coverageRatio,
    };
}

/**
 * Generate a realistic angled invoice document lying on a dark walnut desk so
 * users can test Smart Auto-Crop + Perspective Rectification + OCR in one click.
 */
export async function createSampleDocumentFile(): Promise<File> {
    const width = 1200;
    const height = 1500;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
        throw new Error('Canvas unavailable');
    }

    const deskGrad = ctx.createLinearGradient(0, 0, width, height);
    deskGrad.addColorStop(0, '#3b2b22');
    deskGrad.addColorStop(0.5, '#2d2019');
    deskGrad.addColorStop(1, '#231812');
    ctx.fillStyle = deskGrad;
    ctx.fillRect(0, 0, width, height);

    ctx.strokeStyle = 'rgba(255, 224, 195, 0.045)';
    for (let y = 0; y < height; y += 14) {
        ctx.lineWidth = 3 + (y % 5);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(width * 0.33, y + 6, width * 0.66, y - 6, width, y + 2);
        ctx.stroke();
    }

    const docW = 780;
    const docH = 1040;
    const docCanvas = document.createElement('canvas');
    docCanvas.width = docW;
    docCanvas.height = docH;
    const dctx = docCanvas.getContext('2d')!;

    dctx.fillStyle = '#fcfbf7';
    dctx.fillRect(0, 0, docW, docH);

    dctx.strokeStyle = '#e5e0d5';
    dctx.lineWidth = 2;
    dctx.strokeRect(1, 1, docW - 2, docH - 2);

    dctx.fillStyle = '#142129';
    dctx.fillRect(52, 54, docW - 104, 6);

    dctx.fillStyle = '#111827';
    dctx.font = 'bold 38px Georgia, serif';
    dctx.fillText('NORTHSTAR STUDIO LLC', 52, 118);

    dctx.fillStyle = '#4b5563';
    dctx.font = '20px Arial, sans-serif';
    dctx.fillText('INVOICE #NS-2027-0418', 52, 156);
    dctx.fillText('Date: January 1, 2027', 485, 156);

    dctx.strokeStyle = '#d1d5db';
    dctx.lineWidth = 2;
    dctx.beginPath();
    dctx.moveTo(52, 182);
    dctx.lineTo(docW - 52, 182);
    dctx.stroke();

    dctx.fillStyle = '#111827';
    dctx.font = 'bold 21px Arial, sans-serif';
    dctx.fillText('BILL TO:', 52, 228);
    dctx.font = '21px Arial, sans-serif';
    dctx.fillStyle = '#1f2937';
    dctx.fillText('Mekong Digital Commerce Co.', 52, 260);
    dctx.fillText('142 Norodom Blvd, Phnom Penh', 52, 290);
    dctx.fillText('Account Ref: MDC-8821', 52, 320);

    dctx.fillStyle = '#f3f4f6';
    dctx.fillRect(52, 368, docW - 104, 48);
    dctx.fillStyle = '#111827';
    dctx.font = 'bold 20px Arial, sans-serif';
    dctx.fillText('DESCRIPTION', 68, 399);
    dctx.fillText('QTY', 470, 399);
    dctx.fillText('AMOUNT', 590, 399);

    const rows = [
        ['Document Scanner API Setup', '1', '$450.00'],
        ['OCR Pipeline & Training', '2', '$320.00'],
        ['Cloud Storage Provisioning', '1', '$125.00'],
        ['Priority Support (Annual)', '1', '$180.00'],
    ];

    dctx.font = '21px Arial, sans-serif';
    rows.forEach(([desc, qty, amt], idx) => {
        const y = 460 + idx * 62;
        dctx.fillStyle = '#111827';
        dctx.fillText(desc, 68, y);
        dctx.fillText(qty, 480, y);
        dctx.fillText(amt, 590, y);
        dctx.strokeStyle = '#e5e7eb';
        dctx.lineWidth = 1.5;
        dctx.beginPath();
        dctx.moveTo(52, y + 22);
        dctx.lineTo(docW - 52, y + 22);
        dctx.stroke();
    });

    dctx.fillStyle = '#111827';
    dctx.font = 'bold 26px Arial, sans-serif';
    dctx.fillText('TOTAL DUE:  $1,075.00', 385, 760);

    dctx.fillStyle = '#374151';
    dctx.font = '20px Arial, sans-serif';
    dctx.fillText('Payment Terms: Net 15 Days via Bank Transfer.', 52, 855);
    dctx.fillText('Thank you for your partnership with Northstar Studio.', 52, 892);
    dctx.fillText('Support: billing@northstarstudio.example', 52, 929);

    ctx.save();
    ctx.translate(width * 0.51, height * 0.5);
    ctx.rotate(-0.11);
    ctx.shadowColor = 'rgba(0, 0, 0, 0.52)';
    ctx.shadowBlur = 34;
    ctx.shadowOffsetX = 14;
    ctx.shadowOffsetY = 20;
    ctx.drawImage(docCanvas, -docW / 2, -docH / 2);
    ctx.restore();

    const blob = await new Promise<Blob>((resolve, reject) => {
        canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Sample generation failed'))), 'image/jpeg', 0.92);
    });

    return new File([blob], 'sample-invoice-desk.jpg', { type: 'image/jpeg' });
}

/* -------------------------------------------------------------------------- */
/* Internal Computer Vision & Linear Algebra Helpers                           */
/* -------------------------------------------------------------------------- */

function clamp01(v: number): number {
    return Math.min(1, Math.max(0, v));
}

function boxBlur3x3(src: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        const r0 = (y - 1) * w;
        const r1 = y * w;
        const r2 = (y + 1) * w;
        for (let x = 1; x < w - 1; x++) {
            out[r1 + x] = Math.round(
                (src[r0 + x - 1] +
                    src[r0 + x] +
                    src[r0 + x + 1] +
                    src[r1 + x - 1] +
                    src[r1 + x] +
                    src[r1 + x + 1] +
                    src[r2 + x - 1] +
                    src[r2 + x] +
                    src[r2 + x + 1]) /
                    9,
            );
        }
    }
    return out;
}

function computeSobelMagnitude(gray: Uint8Array, w: number, h: number): Float32Array {
    const mags = new Float32Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        const r0 = (y - 1) * w;
        const r1 = y * w;
        const r2 = (y + 1) * w;
        for (let x = 1; x < w - 1; x++) {
            const gx =
                -gray[r0 + x - 1] +
                gray[r0 + x + 1] -
                2 * gray[r1 + x - 1] +
                2 * gray[r1 + x + 1] -
                gray[r2 + x - 1] +
                gray[r2 + x + 1];
            const gy =
                -gray[r0 + x - 1] -
                2 * gray[r0 + x] -
                gray[r0 + x + 1] +
                gray[r2 + x - 1] +
                2 * gray[r2 + x] +
                gray[r2 + x + 1];
            mags[r1 + x] = Math.hypot(gx, gy);
        }
    }
    return mags;
}

function buildIntegralImage(gray: Uint8Array, w: number, h: number): Uint32Array {
    const stride = w + 1;
    const integral = new Uint32Array(stride * (h + 1));
    for (let y = 0; y < h; y++) {
        let rowSum = 0;
        const srcRow = y * w;
        const dstRow = (y + 1) * stride;
        const prevRow = y * stride;
        for (let x = 0; x < w; x++) {
            rowSum += gray[srcRow + x];
            integral[dstRow + x + 1] = integral[prevRow + x + 1] + rowSum;
        }
    }
    return integral;
}

function queryIntegralMean(integral: Uint32Array, w: number, x1: number, y1: number, x2: number, y2: number): number {
    const stride = w + 1;
    const sum =
        integral[(y2 + 1) * stride + (x2 + 1)] -
        integral[y1 * stride + (x2 + 1)] -
        integral[(y2 + 1) * stride + x1] +
        integral[y1 * stride + x1];
    const count = Math.max(1, (x2 - x1 + 1) * (y2 - y1 + 1));
    return sum / count;
}

function extractQuadFromMask(rawMask: Uint8Array, w: number, h: number): QuadCorners | null {
    // Closing (dilate x2 -> erode x2) seals printed text inside bright paper
    const closed = morphErode(morphErode(morphDilate(morphDilate(rawMask, w, h), w, h), w, h), w, h);
    const component = findBestDocumentComponent(closed, w, h);
    if (!component || component.boundary.length < 12) return null;

    const hull = computeConvexHull(component.boundary);
    const quad = approximateQuadFromHull(hull);
    if (!quad || !isValidDocumentQuad(quad, w, h)) return null;

    const ordered = orderQuadCorners(quad);
    return ordered.map((pt) => ({
        x: clamp01(pt.x / (w - 1)),
        y: clamp01(pt.y / (h - 1)),
    })) as QuadCorners;
}

/**
 * Score a candidate normalized quadrilateral by real border edge strength,
 * interior/exterior contrast, corner angles, and plausible document area.
 */
function scoreDocumentQuad(
    quad: QuadCorners,
    gradMag: Float32Array,
    gray: Uint8Array,
    w: number,
    h: number,
): number {
    const pts = quad.map((p) => ({ x: p.x * (w - 1), y: p.y * (h - 1) }));
    const areaRatio = computeNormalizedQuadArea(quad);
    if (areaRatio < 0.08 || areaRatio > 0.94) return 0;

    // 1. Angle regularity (documents have corners reasonably close to 90 degrees)
    let angleScore = 1;
    for (let i = 0; i < 4; i++) {
        const prev = pts[(i + 3) % 4];
        const curr = pts[i];
        const next = pts[(i + 1) % 4];
        const v1x = prev.x - curr.x;
        const v1y = prev.y - curr.y;
        const v2x = next.x - curr.x;
        const v2y = next.y - curr.y;
        const m1 = Math.hypot(v1x, v1y);
        const m2 = Math.hypot(v2x, v2y);
        if (m1 < Math.min(w, h) * 0.14 || m2 < Math.min(w, h) * 0.14) return 0;
        const cosA = Math.max(-1, Math.min(1, (v1x * v2x + v1y * v2y) / (m1 * m2)));
        const deg = (Math.acos(cosA) * 180) / Math.PI;
        if (deg < 42 || deg > 142) return 0;
        angleScore *= 1 - Math.abs(90 - deg) / 95;
    }

    // 2. Sample Sobel gradient & inside/outside luminance contrast along all 4 edges
    const cx = (pts[0].x + pts[1].x + pts[2].x + pts[3].x) / 4;
    const cy = (pts[0].y + pts[1].y + pts[2].y + pts[3].y) / 4;
    const samplesPerEdge = 24;
    let edgeGradientSum = 0;
    let strongEdgeHits = 0;
    let contrastSum = 0;
    let totalSamples = 0;
    let borderTouchCount = 0;

    for (let e = 0; e < 4; e++) {
        const a = pts[e];
        const b = pts[(e + 1) % 4];
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        if (mx < 3 || mx > w - 4 || my < 3 || my > h - 4) {
            borderTouchCount++;
        }

        // Inward unit normal toward quad centroid
        const ex = b.x - a.x;
        const ey = b.y - a.y;
        const elen = Math.max(1, Math.hypot(ex, ey));
        let nx = -ey / elen;
        let ny = ex / elen;
        if ((cx - mx) * nx + (cy - my) * ny < 0) {
            nx = -nx;
            ny = -ny;
        }

        for (let s = 2; s < samplesPerEdge - 2; s++) {
            const t = s / (samplesPerEdge - 1);
            const px = a.x + ex * t;
            const py = a.y + ey * t;

            // Search +/- 2px perpendicular to edge for peak gradient
            let peakGrad = 0;
            for (let d = -2; d <= 2; d++) {
                const sx = Math.min(w - 2, Math.max(1, Math.round(px + nx * d)));
                const sy = Math.min(h - 2, Math.max(1, Math.round(py + ny * d)));
                const g = gradMag[sy * w + sx];
                if (g > peakGrad) peakGrad = g;
            }
            edgeGradientSum += Math.min(180, peakGrad) / 180;
            if (peakGrad > 32) strongEdgeHits++;

            // Inside vs outside brightness contrast (paper is typically brighter than background)
            const inX = Math.min(w - 1, Math.max(0, Math.round(px + nx * 5)));
            const inY = Math.min(h - 1, Math.max(0, Math.round(py + ny * 5)));
            const outX = Math.min(w - 1, Math.max(0, Math.round(px - nx * 5)));
            const outY = Math.min(h - 1, Math.max(0, Math.round(py - ny * 5)));
            const diff = Math.abs(gray[inY * w + inX] - gray[outY * w + outX]);
            contrastSum += Math.min(90, diff) / 90;
            totalSamples++;
        }
    }

    // Penalize boxes hugging all 4 frame borders (usually background fallback, not a real page)
    if (borderTouchCount >= 4) return 0.1;
    const borderPenalty = borderTouchCount >= 3 ? 0.65 : 1;

    const avgEdge = edgeGradientSum / Math.max(1, totalSamples);
    const edgeSupportRatio = strongEdgeHits / Math.max(1, totalSamples);
    const avgContrast = contrastSum / Math.max(1, totalSamples);
    const areaPreference = areaRatio >= 0.16 && areaRatio <= 0.85 ? 1 : 0.82;

    return (avgEdge * 0.42 + edgeSupportRatio * 0.28 + avgContrast * 0.18 + angleScore * 0.12) * borderPenalty * areaPreference;
}

function computeOtsuThreshold(histogram: Uint32Array, total: number): number {
    let sum = 0;
    for (let t = 0; t < 256; t++) {
        sum += t * histogram[t];
    }

    let sumB = 0;
    let wB = 0;
    let maxVariance = -1;
    let threshold = 64;

    for (let t = 0; t < 256; t++) {
        wB += histogram[t];
        if (wB === 0) continue;
        const wF = total - wB;
        if (wF === 0) break;

        sumB += t * histogram[t];
        const mB = sumB / wB;
        const mF = (sum - sumB) / wF;
        const variance = wB * wF * (mB - mF) * (mB - mF);

        if (variance > maxVariance) {
            maxVariance = variance;
            threshold = t;
        }
    }

    return threshold;
}

function morphDilate(src: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
            const i = row + x;
            if (
                src[i] ||
                src[i - 1] ||
                src[i + 1] ||
                src[i - w] ||
                src[i + w] ||
                src[i - w - 1] ||
                src[i - w + 1] ||
                src[i + w - 1] ||
                src[i + w + 1]
            ) {
                out[i] = 1;
            }
        }
    }
    return out;
}

function morphErode(src: Uint8Array, w: number, h: number): Uint8Array {
    const out = new Uint8Array(w * h);
    for (let y = 1; y < h - 1; y++) {
        const row = y * w;
        for (let x = 1; x < w - 1; x++) {
            const i = row + x;
            if (
                src[i] &&
                src[i - 1] &&
                src[i + 1] &&
                src[i - w] &&
                src[i + w] &&
                src[i - w - 1] &&
                src[i - w + 1] &&
                src[i + w - 1] &&
                src[i + w + 1]
            ) {
                out[i] = 1;
            }
        }
    }
    return out;
}

interface ComponentResult {
    area: number;
    boundary: Array<{ x: number; y: number }>;
    score: number;
}

function findBestDocumentComponent(mask: Uint8Array, w: number, h: number): ComponentResult | null {
    const total = w * h;
    const visited = new Uint8Array(total);
    const queue = new Int32Array(total);
    let best: ComponentResult | null = null;

    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const startIdx = y * w + x;
            if (!mask[startIdx] || visited[startIdx]) continue;

            let head = 0;
            let tail = 0;
            queue[tail++] = startIdx;
            visited[startIdx] = 1;

            let area = 0;
            let sumX = 0;
            let sumY = 0;
            let touchesLeft = false;
            let touchesRight = false;
            let touchesTop = false;
            let touchesBottom = false;
            const boundary: Array<{ x: number; y: number }> = [];

            while (head < tail) {
                const idx = queue[head++];
                area++;
                const cx = idx % w;
                const cy = (idx - cx) / w;
                sumX += cx;
                sumY += cy;

                if (cx <= 2) touchesLeft = true;
                if (cx >= w - 3) touchesRight = true;
                if (cy <= 2) touchesTop = true;
                if (cy >= h - 3) touchesBottom = true;

                let isBoundary = false;
                const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
                for (const n of neighbors) {
                    if (n < 0 || n >= total || !mask[n]) {
                        isBoundary = true;
                        continue;
                    }
                    if (!visited[n]) {
                        visited[n] = 1;
                        queue[tail++] = n;
                    }
                }
                if (isBoundary) {
                    boundary.push({ x: cx, y: cy });
                }
            }

            const ratio = area / total;
            if (ratio < 0.08 || ratio > 0.94) continue;

            const borderHits =
                (touchesLeft ? 1 : 0) + (touchesRight ? 1 : 0) + (touchesTop ? 1 : 0) + (touchesBottom ? 1 : 0);
            if (borderHits === 4 && ratio > 0.85) continue;

            // Favor larger components closer to the center of the camera viewfinder
            const centerDist = Math.hypot(sumX / area / w - 0.5, sumY / area / h - 0.5);
            const score = ratio * (1 - centerDist * 0.65) * (borderHits >= 3 ? 0.65 : 1);

            if (!best || score > best.score) {
                best = { area, boundary, score };
            }
        }
    }

    return best;
}

function computeConvexHull(points: Array<{ x: number; y: number }>): Array<{ x: number; y: number }> {
    const sorted = [...points].sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
    const cross = (o: { x: number; y: number }, a: { x: number; y: number }, b: { x: number; y: number }) =>
        (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

    const lower: Array<{ x: number; y: number }> = [];
    for (const p of sorted) {
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
            lower.pop();
        }
        lower.push(p);
    }

    const upper: Array<{ x: number; y: number }> = [];
    for (let i = sorted.length - 1; i >= 0; i--) {
        const p = sorted[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
            upper.pop();
        }
        upper.push(p);
    }

    upper.pop();
    lower.pop();
    return lower.concat(upper);
}

function approximateQuadFromHull(
    hull: Array<{ x: number; y: number }>,
): [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint] | null {
    if (hull.length < 4) return null;

    const pts = [...hull];
    while (pts.length > 20) {
        let minIdx = 0;
        let minArea = Infinity;
        for (let i = 0; i < pts.length; i++) {
            const prev = pts[(i - 1 + pts.length) % pts.length];
            const curr = pts[i];
            const next = pts[(i + 1) % pts.length];
            const area = Math.abs(
                (prev.x * (curr.y - next.y) + curr.x * (next.y - prev.y) + next.x * (prev.y - curr.y)) * 0.5,
            );
            if (area < minArea) {
                minArea = area;
                minIdx = i;
            }
        }
        pts.splice(minIdx, 1);
    }

    const n = pts.length;
    let bestArea = -1;
    let bestQuad: [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint] | null = null;

    const triArea = (a: NormalizedPoint, b: NormalizedPoint, c: NormalizedPoint) =>
        Math.abs((a.x * (b.y - c.y) + b.x * (c.y - a.y) + c.x * (a.y - b.y)) * 0.5);

    for (let i = 0; i < n - 3; i++) {
        for (let j = i + 1; j < n - 2; j++) {
            for (let k = j + 1; k < n - 1; k++) {
                const baseArea = triArea(pts[i], pts[j], pts[k]);
                for (let l = k + 1; l < n; l++) {
                    const area = baseArea + triArea(pts[i], pts[k], pts[l]);
                    if (area > bestArea) {
                        bestArea = area;
                        bestQuad = [pts[i], pts[j], pts[k], pts[l]];
                    }
                }
            }
        }
    }

    return bestQuad;
}

function orderQuadCorners(points: NormalizedPoint[]): QuadCorners {
    const cx = points.reduce((s, p) => s + p.x, 0) / points.length;
    const cy = points.reduce((s, p) => s + p.y, 0) / points.length;

    const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

    let tlIdx = 0;
    let minSum = Infinity;
    sorted.forEach((p, idx) => {
        const sum = p.x + p.y;
        if (sum < minSum) {
            minSum = sum;
            tlIdx = idx;
        }
    });

    return [
        sorted[tlIdx],
        sorted[(tlIdx + 1) % 4],
        sorted[(tlIdx + 2) % 4],
        sorted[(tlIdx + 3) % 4],
    ] as QuadCorners;
}

function isValidDocumentQuad(quad: QuadCorners, w: number, h: number): boolean {
    const ordered = orderQuadCorners(quad);
    const [tl, tr, br, bl] = ordered;

    const minSide = Math.min(w, h) * 0.14;
    if (
        Math.hypot(tr.x - tl.x, tr.y - tl.y) < minSide ||
        Math.hypot(br.x - tr.x, br.y - tr.y) < minSide ||
        Math.hypot(bl.x - br.x, bl.y - br.y) < minSide ||
        Math.hypot(tl.x - bl.x, tl.y - bl.y) < minSide
    ) {
        return false;
    }

    const area =
        0.5 *
        Math.abs(
            tl.x * tr.y +
                tr.x * br.y +
                br.x * bl.y +
                bl.x * tl.y -
                (tl.y * tr.x + tr.y * br.x + br.y * bl.x + bl.y * tl.x),
        );

    const ratio = area / (w * h);
    return ratio >= 0.08 && ratio <= 0.95;
}

function detectViaEdges(mags: Float32Array, w: number, h: number): QuadCorners | null {
    let sum = 0;
    let count = 0;
    for (let y = 2; y < h - 2; y++) {
        for (let x = 2; x < w - 2; x++) {
            sum += mags[y * w + x];
            count++;
        }
    }

    const threshold = Math.max(42, (sum / Math.max(1, count)) * 2.3);
    const edgePoints: Array<{ x: number; y: number }> = [];

    for (let y = 3; y < h - 3; y++) {
        for (let x = 3; x < w - 3; x++) {
            if (mags[y * w + x] >= threshold) {
                edgePoints.push({ x, y });
            }
        }
    }

    if (edgePoints.length < 40) return null;

    const hull = computeConvexHull(edgePoints);
    const quad = approximateQuadFromHull(hull);
    if (!quad || !isValidDocumentQuad(quad, w, h)) return null;

    const ordered = orderQuadCorners(quad);
    return ordered.map((pt) => ({
        x: clamp01(pt.x / (w - 1)),
        y: clamp01(pt.y / (h - 1)),
    })) as QuadCorners;
}

function computeNormalizedQuadArea(quad: QuadCorners): number {
    const [a, b, c, d] = quad;
    return (
        0.5 *
        Math.abs(a.x * b.y + b.x * c.y + c.x * d.y + d.x * a.y - (a.y * b.x + b.y * c.x + c.y * d.x + d.y * a.x))
    );
}

function solveHomography(src: QuadCorners, dst: QuadCorners): number[] {
    const A: number[][] = [];
    const B: number[] = [];

    for (let i = 0; i < 4; i++) {
        const sx = src[i].x;
        const sy = src[i].y;
        const dx = dst[i].x;
        const dy = dst[i].y;

        A.push([sx, sy, 1, 0, 0, 0, -dx * sx, -dx * sy]);
        B.push(dx);

        A.push([0, 0, 0, sx, sy, 1, -dy * sx, -dy * sy]);
        B.push(dy);
    }

    return gaussianElimination(A, B);
}

function gaussianElimination(A: number[][], b: number[]): number[] {
    const n = b.length;
    const M = A.map((row, i) => [...row, b[i]]);

    for (let col = 0; col < n; col++) {
        let pivot = col;
        for (let row = col + 1; row < n; row++) {
            if (Math.abs(M[row][col]) > Math.abs(M[pivot][col])) {
                pivot = row;
            }
        }
        [M[col], M[pivot]] = [M[pivot], M[col]];

        const div = M[col][col] || 1e-12;
        for (let j = col; j <= n; j++) {
            M[col][j] /= div;
        }

        for (let row = 0; row < n; row++) {
            if (row === col) continue;
            const factor = M[row][col];
            for (let j = col; j <= n; j++) {
                M[row][j] -= factor * M[col][j];
            }
        }
    }

    return M.map((row) => row[n]);
}

function applyDocumentEnhancement(pixels: Uint8ClampedArray, w: number, h: number, mode: 'enhance' | 'bw'): void {
    const total = w * h;

    // 1. Build per-channel integral images for O(1) local illumination estimation
    //    This removes uneven phone/hand shadows and warm indoor lighting casts.
    const rPlane = new Uint8Array(total);
    const gPlane = new Uint8Array(total);
    const bPlane = new Uint8Array(total);
    const lumPlane = new Uint8Array(total);

    for (let i = 0; i < total; i++) {
        const p = i * 4;
        const r = pixels[p];
        const g = pixels[p + 1];
        const b = pixels[p + 2];
        rPlane[i] = r;
        gPlane[i] = g;
        bPlane[i] = b;
        lumPlane[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
    }

    const radius = Math.min(84, Math.max(24, Math.round(Math.min(w, h) * 0.065)));

    if (mode === 'bw') {
        const lumIntegral = buildIntegralImage(lumPlane, w, h);
        for (let y = 0; y < h; y++) {
            const y1 = Math.max(0, y - radius);
            const y2 = Math.min(h - 1, y + radius);
            const row = y * w;
            for (let x = 0; x < w; x++) {
                const x1 = Math.max(0, x - radius);
                const x2 = Math.min(w - 1, x + radius);
                const localMean = queryIntegralMean(lumIntegral, w, x1, y1, x2, y2);
                const i = row + x;
                const lum = lumPlane[i];
                // Soft anti-aliased adaptive threshold preserves fine Khmer coeng/vowel strokes
                const threshold = localMean - 14;
                const v =
                    lum < threshold - 12
                        ? 0
                        : lum > threshold + 10
                          ? 255
                          : Math.round(((lum - (threshold - 12)) / 22) * 255);
                const p = i * 4;
                pixels[p] = v;
                pixels[p + 1] = v;
                pixels[p + 2] = v;
            }
        }
        return;
    }

    // 'enhance' mode: white-balance + shadow removal + gentle contrast + unsharp sharpening
    const rInt = buildIntegralImage(rPlane, w, h);
    const gInt = buildIntegralImage(gPlane, w, h);
    const bInt = buildIntegralImage(bPlane, w, h);

    const normR = new Uint8Array(total);
    const normG = new Uint8Array(total);
    const normB = new Uint8Array(total);

    for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - radius);
        const y2 = Math.min(h - 1, y + radius);
        const row = y * w;
        for (let x = 0; x < w; x++) {
            const x1 = Math.max(0, x - radius);
            const x2 = Math.min(w - 1, x + radius);
            const bgR = Math.max(48, queryIntegralMean(rInt, w, x1, y1, x2, y2));
            const bgG = Math.max(48, queryIntegralMean(gInt, w, x1, y1, x2, y2));
            const bgB = Math.max(48, queryIntegralMean(bInt, w, x1, y1, x2, y2));
            const i = row + x;

            // Normalize local paper background toward crisp white (~252) while deepening dark ink
            normR[i] = normalizeDocumentChannel(rPlane[i], bgR);
            normG[i] = normalizeDocumentChannel(gPlane[i], bgG);
            normB[i] = normalizeDocumentChannel(bPlane[i], bgB);
        }
    }

    // Mild 3x3 unsharp mask to sharpen letter edges (greatly helps Khmer & small print OCR)
    const blurR = boxBlur3x3(normR, w, h);
    const blurG = boxBlur3x3(normG, w, h);
    const blurB = boxBlur3x3(normB, w, h);
    const sharpenAmount = 0.45;

    for (let y = 0; y < h; y++) {
        const row = y * w;
        const isEdge = y === 0 || y === h - 1;
        for (let x = 0; x < w; x++) {
            const i = row + x;
            const p = i * 4;
            if (isEdge || x === 0 || x === w - 1) {
                pixels[p] = normR[i];
                pixels[p + 1] = normG[i];
                pixels[p + 2] = normB[i];
                continue;
            }
            pixels[p] = clampByte(normR[i] + (normR[i] - blurR[i]) * sharpenAmount);
            pixels[p + 1] = clampByte(normG[i] + (normG[i] - blurG[i]) * sharpenAmount);
            pixels[p + 2] = clampByte(normB[i] + (normB[i] - blurB[i]) * sharpenAmount);
        }
    }
}

function normalizeDocumentChannel(val: number, localBg: number): number {
    // Ratio to local paper illumination; 1.0 = paper background, < 0.7 = ink
    const ratio = val / localBg;
    // Gently push near-paper values (> 0.93) to clean white and deepen ink (< 0.8) without clipping strokes
    if (ratio >= 0.94) return 255;
    const stretched = ((ratio - 0.12) / (0.94 - 0.12)) * 255;
    return clampByte(stretched);
}

function clampByte(v: number): number {
    return v <= 0 ? 0 : v >= 255 ? 255 : Math.round(v);
}
