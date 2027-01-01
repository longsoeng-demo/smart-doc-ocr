export interface NormalizedPoint {
    /** Normalized X coordinate in [0, 1] relative to image width */
    x: number;
    /** Normalized Y coordinate in [0, 1] relative to image height */
    y: number;
}

export type QuadCorners = [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint];

export type EnhancementMode = 'enhance' | 'original' | 'bw';

export interface SmartCropDetection {
    corners: QuadCorners;
    detected: boolean;
    coverageRatio: number;
}

export interface SmartCropResult {
    blob: Blob;
    dataUrl: string;
    width: number;
    height: number;
    corners: QuadCorners;
    detected: boolean;
    coverageRatio: number;
}

const DEFAULT_INSET_CORNERS: QuadCorners = [
    { x: 0.04, y: 0.04 },
    { x: 0.96, y: 0.04 },
    { x: 0.96, y: 0.96 },
    { x: 0.04, y: 0.96 },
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
 * Automatically detect the 4 corners of a document sheet inside a photo.
 * Uses border-background modeling, adaptive Otsu thresholding, morphological
 * closing, largest connected component extraction, convex hull, and optimal
 * 4-point quadrilateral approximation with an edge-based fallback.
 */
export function detectDocumentCorners(img: HTMLImageElement): SmartCropDetection {
    const maxDim = 400;
    const scale = Math.min(1, maxDim / Math.max(img.naturalWidth, img.naturalHeight));
    const w = Math.max(32, Math.round(img.naturalWidth * scale));
    const h = Math.max(32, Math.round(img.naturalHeight * scale));

    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    if (!ctx) {
        return { corners: DEFAULT_INSET_CORNERS, detected: false, coverageRatio: 0.85 };
    }

    ctx.drawImage(img, 0, 0, w, h);
    const { data } = ctx.getImageData(0, 0, w, h);

    // 1. Model background color from the outer 4% border ring
    const borderMarginX = Math.max(3, Math.round(w * 0.04));
    const borderMarginY = Math.max(3, Math.round(h * 0.04));
    let bgR = 0;
    let bgG = 0;
    let bgB = 0;
    let bgCount = 0;

    for (let y = 0; y < h; y++) {
        const isYBorder = y < borderMarginY || y >= h - borderMarginY;
        for (let x = 0; x < w; x++) {
            if (!isYBorder && x >= borderMarginX && x < w - borderMarginX) {
                continue;
            }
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

    // 2. Compute foreground score per pixel (color distance + bright-paper boost)
    const total = w * h;
    const scores = new Uint8Array(total);
    const gray = new Uint8Array(total);
    const histogram = new Uint32Array(256);

    for (let i = 0; i < total; i++) {
        const idx = i * 4;
        const r = data[idx];
        const g = data[idx + 1];
        const b = data[idx + 2];
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        gray[i] = Math.round(lum);

        const dr = r - bgR;
        const dg = g - bgG;
        const db = b - bgB;
        const colorDist = Math.sqrt(dr * dr + dg * dg + db * db);

        // Paper documents are usually brighter & lower saturation than desk/table backgrounds
        const maxC = Math.max(r, g, b);
        const minC = Math.min(r, g, b);
        const saturation = maxC > 0 ? (maxC - minC) / maxC : 0;
        const brightPaperBonus = bgLum < 175 && lum > bgLum + 25 && saturation < 0.28 ? 35 : 0;

        const score = Math.min(255, Math.round(colorDist * 0.9 + brightPaperBonus));
        scores[i] = score;
        histogram[score]++;
    }

    // 3. Otsu threshold on foreground score
    const otsuThreshold = Math.max(28, computeOtsuThreshold(histogram, total));
    const mask = new Uint8Array(total);
    for (let i = 0; i < total; i++) {
        mask[i] = scores[i] >= otsuThreshold ? 1 : 0;
    }

    // Morphological closing (dilate x2 -> erode x2) to seal dark text inside bright paper
    const closed = morphErode(morphErode(morphDilate(morphDilate(mask, w, h), w, h), w, h), w, h);

    // 4. Find largest connected component not overwhelmingly filling the entire frame
    const component = findLargestComponent(closed, w, h);
    const coverage = component ? component.area / total : 0;

    if (component && coverage >= 0.08 && coverage <= 0.95 && component.boundary.length >= 12) {
        const hull = computeConvexHull(component.boundary);
        const quad = approximateQuadFromHull(hull);
        if (quad && isValidDocumentQuad(quad, w, h)) {
            const ordered = orderQuadCorners(quad);
            return {
                corners: ordered.map((pt) => ({
                    x: clamp01(pt.x / (w - 1)),
                    y: clamp01(pt.y / (h - 1)),
                })) as QuadCorners,
                detected: true,
                coverageRatio: coverage,
            };
        }
    }

    // 5. Fallback: Sobel edge density bounding box (handles documents with thin borders)
    const edgeQuad = detectViaEdges(gray, w, h);
    if (edgeQuad) {
        return {
            corners: edgeQuad,
            detected: true,
            coverageRatio: computeNormalizedQuadArea(edgeQuad),
        };
    }

    return {
        corners: DEFAULT_INSET_CORNERS,
        detected: false,
        coverageRatio: 0.85,
    };
}

/**
 * Perspective-warp (rectify) the detected quadrilateral into a clean, flat
 * top-down document image and optionally enhance contrast for sharp OCR.
 */
export async function warpAndEnhanceDocument(
    img: HTMLImageElement,
    corners: QuadCorners,
    mode: EnhancementMode = 'enhance',
): Promise<SmartCropResult> {
    const srcW = img.naturalWidth;
    const srcH = img.naturalHeight;

    // Limit working source canvas to 2200px to keep perspective warp crisp and fast
    const srcScale = Math.min(1, 2200 / Math.max(srcW, srcH));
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

    // Cap output dimensions while preserving aspect ratio (optimal for Tesseract 300dpi clarity)
    const maxOut = 1650;
    if (Math.max(dstW, dstH) > maxOut) {
        const s = maxOut / Math.max(dstW, dstH);
        dstW = Math.round(dstW * s);
        dstH = Math.round(dstH * s);
    }

    // Solve homography mapping destination rectangle -> source quadrilateral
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

            // Bilinear interpolation for sharp text strokes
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

    const blob = await new Promise<Blob>((resolve, reject) => {
        dstCanvas.toBlob(
            (b) => {
                if (b) {
                    resolve(b);
                } else {
                    reject(new Error('Failed to encode cropped document image.'));
                }
            },
            'image/png',
            0.95,
        );
    });

    const dataUrl = dstCanvas.toDataURL('image/png');

    return {
        blob,
        dataUrl,
        width: dstW,
        height: dstH,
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
): Promise<SmartCropResult> {
    const img = await loadImageElement(source);
    const detection = detectDocumentCorners(img);
    const warped = await warpAndEnhanceDocument(img, detection.corners, mode);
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

    // 1. Textured dark walnut desk surface
    const deskGrad = ctx.createLinearGradient(0, 0, width, height);
    deskGrad.addColorStop(0, '#3b2b22');
    deskGrad.addColorStop(0.5, '#2d2019');
    deskGrad.addColorStop(1, '#231812');
    ctx.fillStyle = deskGrad;
    ctx.fillRect(0, 0, width, height);

    // Subtle wood grain bands
    ctx.strokeStyle = 'rgba(255, 224, 195, 0.045)';
    for (let y = 0; y < height; y += 14) {
        ctx.lineWidth = 3 + (y % 5);
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.bezierCurveTo(width * 0.33, y + 6, width * 0.66, y - 6, width, y + 2);
        ctx.stroke();
    }

    // 2. Render crisp printed invoice onto an offscreen sheet first
    const docW = 780;
    const docH = 1040;
    const docCanvas = document.createElement('canvas');
    docCanvas.width = docW;
    docCanvas.height = docH;
    const dctx = docCanvas.getContext('2d')!;

    dctx.fillStyle = '#fcfbf7';
    dctx.fillRect(0, 0, docW, docH);

    // Subtle paper border
    dctx.strokeStyle = '#e5e0d5';
    dctx.lineWidth = 2;
    dctx.strokeRect(1, 1, docW - 2, docH - 2);

    // Header band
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

    // Billing block
    dctx.fillStyle = '#111827';
    dctx.font = 'bold 21px Arial, sans-serif';
    dctx.fillText('BILL TO:', 52, 228);
    dctx.font = '21px Arial, sans-serif';
    dctx.fillStyle = '#1f2937';
    dctx.fillText('Mekong Digital Commerce Co.', 52, 260);
    dctx.fillText('142 Norodom Blvd, Phnom Penh', 52, 290);
    dctx.fillText('Account Ref: MDC-8821', 52, 320);

    // Table header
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

    // Totals
    dctx.fillStyle = '#111827';
    dctx.font = 'bold 26px Arial, sans-serif';
    dctx.fillText('TOTAL DUE:  $1,075.00', 385, 760);

    // Footer note
    dctx.fillStyle = '#374151';
    dctx.font = '20px Arial, sans-serif';
    dctx.fillText('Payment Terms: Net 15 Days via Bank Transfer.', 52, 855);
    dctx.fillText('Thank you for your partnership with Northstar Studio.', 52, 892);
    dctx.fillText('Support: billing@northstarstudio.example', 52, 929);

    // 3. Draw the paper sheet rotated & slightly tilted on the desk with realistic drop shadow
    ctx.save();
    ctx.translate(width * 0.51, height * 0.5);
    ctx.rotate(-0.11); // ~ -6.3 deg natural handheld photo tilt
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
}

function findLargestComponent(mask: Uint8Array, w: number, h: number): ComponentResult | null {
    const visited = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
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
            const boundary: Array<{ x: number; y: number }> = [];

            while (head < tail) {
                const idx = queue[head++];
                area++;
                const cx = idx % w;
                const cy = (idx - cx) / w;

                let isBoundary = false;
                const neighbors = [idx - 1, idx + 1, idx - w, idx + w];
                for (const n of neighbors) {
                    if (n < 0 || n >= w * h || !mask[n]) {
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

            if (!best || area > best.area) {
                best = { area, boundary };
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

/**
 * Reduce a convex hull to the maximum-area 4-vertex quadrilateral.
 * Because convex hulls of document sheets have ~10–40 vertices, exact search
 * over reduced vertices gives ultra-accurate corners even for tilted documents!
 */
function approximateQuadFromHull(
    hull: Array<{ x: number; y: number }>,
): [NormalizedPoint, NormalizedPoint, NormalizedPoint, NormalizedPoint] | null {
    if (hull.length < 4) return null;

    // Iteratively drop the vertex contributing the least triangle area until <= 24 points
    const pts = [...hull];
    while (pts.length > 24) {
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

    // Sort clockwise around centroid starting from top-left
    const sorted = [...points].sort((a, b) => Math.atan2(a.y - cy, a.x - cx) - Math.atan2(b.y - cy, b.x - cx));

    // Rotate array so index 0 is the corner closest to top-left (smallest x + y)
    let tlIdx = 0;
    let minSum = Infinity;
    sorted.forEach((p, idx) => {
        const sum = p.x + p.y;
        if (sum < minSum) {
            minSum = sum;
            tlIdx = idx;
        }
    });

    const rotated = [
        sorted[tlIdx],
        sorted[(tlIdx + 1) % 4],
        sorted[(tlIdx + 2) % 4],
        sorted[(tlIdx + 3) % 4],
    ] as QuadCorners;

    return rotated;
}

function isValidDocumentQuad(quad: QuadCorners, w: number, h: number): boolean {
    const ordered = orderQuadCorners(quad);
    const [tl, tr, br, bl] = ordered;

    const minSide = Math.min(w, h) * 0.16;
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
    return ratio >= 0.08 && ratio <= 0.96;
}

function detectViaEdges(gray: Uint8Array, w: number, h: number): QuadCorners | null {
    const mags = new Float32Array(w * h);
    let sum = 0;
    let count = 0;

    for (let y = 1; y < h - 1; y++) {
        for (let x = 1; x < w - 1; x++) {
            const i = y * w + x;
            const gx =
                -gray[i - w - 1] +
                gray[i - w + 1] -
                2 * gray[i - 1] +
                2 * gray[i + 1] -
                gray[i + w - 1] +
                gray[i + w + 1];
            const gy =
                -gray[i - w - 1] -
                2 * gray[i - w] -
                gray[i - w + 1] +
                gray[i + w - 1] +
                2 * gray[i + w] +
                gray[i + w + 1];
            const mag = Math.hypot(gx, gy);
            mags[i] = mag;
            sum += mag;
            count++;
        }
    }

    const threshold = Math.max(45, (sum / Math.max(1, count)) * 2.2);
    let minX = w;
    let minY = h;
    let maxX = 0;
    let maxY = 0;
    let edgeHits = 0;

    for (let y = 2; y < h - 2; y++) {
        for (let x = 2; x < w - 2; x++) {
            if (mags[y * w + x] >= threshold) {
                edgeHits++;
                if (x < minX) minX = x;
                if (x > maxX) maxX = x;
                if (y < minY) minY = y;
                if (y > maxY) maxY = y;
            }
        }
    }

    if (edgeHits < 40 || maxX - minX < w * 0.25 || maxY - minY < h * 0.25) {
        return null;
    }

    const padX = w * 0.03;
    const padY = h * 0.03;
    const x1 = clamp01((minX - padX) / (w - 1));
    const y1 = clamp01((minY - padY) / (h - 1));
    const x2 = clamp01((maxX + padX) / (w - 1));
    const y2 = clamp01((maxY + padY) / (h - 1));

    return [
        { x: x1, y: y1 },
        { x: x2, y: y1 },
        { x: x2, y: y2 },
        { x: x1, y: y2 },
    ];
}

function computeNormalizedQuadArea(quad: QuadCorners): number {
    const [a, b, c, d] = quad;
    return (
        0.5 *
        Math.abs(a.x * b.y + b.x * c.y + c.x * d.y + d.x * a.y - (a.y * b.x + b.y * c.x + c.y * d.x + d.y * a.x))
    );
}

/**
 * Solve 8x8 projective homography mapping 4 source points -> 4 destination points.
 */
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
    const lumHist = new Uint32Array(256);

    for (let i = 0; i < total; i++) {
        const idx = i * 4;
        const lum = Math.round(0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2]);
        lumHist[lum]++;
    }

    // Find 2nd and 92nd percentile luminance to whiten paper background and deepen ink
    let lowCut = 0;
    let highCut = 255;
    let acc = 0;
    for (let i = 0; i < 256; i++) {
        acc += lumHist[i];
        if (acc >= total * 0.02) {
            lowCut = i;
            break;
        }
    }
    acc = 0;
    for (let i = 255; i >= 0; i--) {
        acc += lumHist[i];
        if (acc >= total * 0.08) {
            highCut = i;
            break;
        }
    }
    const span = Math.max(30, highCut - lowCut);

    if (mode === 'enhance') {
        for (let i = 0; i < total; i++) {
            const idx = i * 4;
            for (let c = 0; c < 3; c++) {
                const stretched = ((pixels[idx + c] - lowCut) / span) * 255;
                // Gentle S-curve contrast boost while preserving crisp dark ink
                const clamped = Math.min(255, Math.max(0, stretched));
                pixels[idx + c] = clamped > 228 ? 255 : Math.round(clamped);
            }
        }
        return;
    }

    // 'bw' high-contrast document mode using Otsu threshold with soft anti-aliased transition
    const otsu = computeOtsuThreshold(lumHist, total);
    const thresh = Math.max(lowCut + 15, Math.min(highCut - 15, otsu));
    for (let i = 0; i < total; i++) {
        const idx = i * 4;
        const lum = 0.299 * pixels[idx] + 0.587 * pixels[idx + 1] + 0.114 * pixels[idx + 2];
        // Soft ramp around threshold keeps letter edges anti-aliased for higher OCR accuracy
        const v = lum < thresh - 18 ? 0 : lum > thresh + 14 ? 255 : Math.round(((lum - (thresh - 18)) / 32) * 255);
        pixels[idx] = v;
        pixels[idx + 1] = v;
        pixels[idx + 2] = v;
    }
}
