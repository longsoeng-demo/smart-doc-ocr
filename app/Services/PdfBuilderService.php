<?php

namespace App\Services;

use Illuminate\Support\Facades\Storage;
use RuntimeException;

/**
 * Pure-PHP PDF 1.4 builder that embeds one or more document images (PNG/JPEG/WebP)
 * as clean A4 pages using baseline DCT JPEG streams — zero external binaries required.
 */
class PdfBuilderService
{
    /**
     * Build a multi-page PDF binary string from storage paths on the public disk.
     *
     * @param  list<string>  $storagePaths
     */
    public function buildFromPublicPaths(array $storagePaths, string $title = 'Scanned Document'): string
    {
        $disk = Storage::disk('public');
        $pages = [];

        foreach ($storagePaths as $path) {
            if (! $path || ! $disk->exists($path)) {
                continue;
            }

            $raw = $disk->get($path);
            if (! is_string($raw) || $raw === '') {
                continue;
            }

            $prepared = $this->prepareBaselineJpeg($raw);
            if ($prepared !== null) {
                $pages[] = $prepared;
            }
        }

        if ($pages === []) {
            throw new RuntimeException('No readable document images were found for PDF export.');
        }

        return $this->assemblePdf($pages, $title);
    }

    /**
     * Convert any GD-supported image (PNG, JPEG, WebP) into a baseline non-progressive
     * RGB JPEG with white background compositing so every PDF viewer renders it cleanly.
     *
     * @return array{jpeg: string, width: int, height: int}|null
     */
    private function prepareBaselineJpeg(string $rawBytes): ?array
    {
        $src = @imagecreatefromstring($rawBytes);
        if ($src === false) {
            return null;
        }

        $width = imagesx($src);
        $height = imagesy($src);

        if ($width <= 0 || $height <= 0) {
            imagedestroy($src);

            return null;
        }

        // Cap extreme dimensions to keep PDF crisp yet fast and memory-safe
        $maxDim = 2200;
        $dstW = $width;
        $dstH = $height;
        if (max($width, $height) > $maxDim) {
            $scale = $maxDim / max($width, $height);
            $dstW = max(1, (int) round($width * $scale));
            $dstH = max(1, (int) round($height * $scale));
        }

        $canvas = imagecreatetruecolor($dstW, $dstH);
        $white = imagecolorallocate($canvas, 255, 255, 255);
        imagefilledrectangle($canvas, 0, 0, $dstW, $dstH, $white);
        imagecopyresampled($canvas, $src, 0, 0, 0, 0, $dstW, $dstH, $width, $height);
        imagedestroy($src);

        // PDF DCTDecode requires baseline (non-interlaced) JPEG
        imageinterlace($canvas, false);

        ob_start();
        imagejpeg($canvas, null, 88);
        $jpeg = (string) ob_get_clean();
        imagedestroy($canvas);

        if ($jpeg === '') {
            return null;
        }

        return [
            'jpeg' => $jpeg,
            'width' => $dstW,
            'height' => $dstH,
        ];
    }

    /**
     * Assemble a valid PDF 1.4 document with one image page per entry.
     *
     * @param  list<array{jpeg: string, width: int, height: int}>  $pages
     */
    private function assemblePdf(array $pages, string $title): string
    {
        $objects = [];
        $nextId = 1;

        $catalogId = $nextId++;
        $pagesId = $nextId++;
        $infoId = $nextId++;

        $pageIds = [];

        foreach ($pages as $index => $page) {
            $imgId = $nextId++;
            $contentId = $nextId++;
            $pageId = $nextId++;
            $pageIds[] = $pageId;

            $imgW = $page['width'];
            $imgH = $page['height'];
            $landscape = $imgW > $imgH;

            // Standard A4 in PDF points (72 dpi): 595.28 x 841.89
            $pageW = $landscape ? 841.89 : 595.28;
            $pageH = $landscape ? 595.28 : 841.89;
            $margin = 18.0;

            $availW = $pageW - 2 * $margin;
            $availH = $pageH - 2 * $margin;
            $scale = min($availW / $imgW, $availH / $imgH);

            $drawW = $imgW * $scale;
            $drawH = $imgH * $scale;
            $offsetX = ($pageW - $drawW) / 2;
            $offsetY = ($pageH - $drawH) / 2;

            $imgName = 'Im'.($index + 1);
            $jpeg = $page['jpeg'];
            $jpegLen = strlen($jpeg);

            $objects[$imgId] = "<< /Type /XObject /Subtype /Image /Width {$imgW} /Height {$imgH} "
                ."/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length {$jpegLen} >>\n"
                ."stream\n{$jpeg}\nendstream";

            $stream = sprintf(
                "q\n%.2F 0 0 %.2F %.2F %.2F cm\n/%s Do\nQ\n",
                $drawW,
                $drawH,
                $offsetX,
                $offsetY,
                $imgName,
            );
            $streamLen = strlen($stream);

            $objects[$contentId] = "<< /Length {$streamLen} >>\nstream\n{$stream}endstream";

            $objects[$pageId] = sprintf(
                '<< /Type /Page /Parent %d 0 R /MediaBox [0 0 %.2F %.2F] /Resources << /XObject << /%s %d 0 R >> >> /Contents %d 0 R >>',
                $pagesId,
                $pageW,
                $pageH,
                $imgName,
                $imgId,
                $contentId,
            );
        }

        $kids = implode(' ', array_map(fn (int $id) => "{$id} 0 R", $pageIds));
        $pageCount = count($pageIds);

        $objects[$catalogId] = "<< /Type /Catalog /Pages {$pagesId} 0 R >>";
        $objects[$pagesId] = "<< /Type /Pages /Kids [{$kids}] /Count {$pageCount} >>";

        $safeTitle = $this->escapePdfAscii($title);
        $objects[$infoId] = "<< /Title ({$safeTitle}) /Creator (SmartDoc OCR) /Producer (SmartDoc OCR PDF Builder) >>";

        ksort($objects);

        $pdf = "%PDF-1.4\n%\xE2\xE3\xCF\xD3\n";
        $offsets = [0 => 0];

        foreach ($objects as $id => $body) {
            $offsets[$id] = strlen($pdf);
            $pdf .= "{$id} 0 obj\n{$body}\nendobj\n";
        }

        $xrefOffset = strlen($pdf);
        $totalObjects = count($objects) + 1;
        $pdf .= "xref\n0 {$totalObjects}\n";
        $pdf .= "0000000000 65535 f \n";

        for ($id = 1; $id < $totalObjects; $id++) {
            $pdf .= sprintf("%010d 00000 n \n", $offsets[$id]);
        }

        $pdf .= "trailer\n<< /Size {$totalObjects} /Root {$catalogId} 0 R /Info {$infoId} 0 R >>\n";
        $pdf .= "startxref\n{$xrefOffset}\n%%EOF\n";

        return $pdf;
    }

    private function escapePdfAscii(string $value): string
    {
        $ascii = preg_replace('/[^\x20-\x7E]/', '', $value) ?? '';
        $ascii = trim($ascii) !== '' ? trim($ascii) : 'Scanned Document';

        return str_replace(['\\', '(', ')'], ['\\\\', '\\(', '\\)'], $ascii);
    }
}
