<?php

namespace App\Http\Controllers;

use App\Models\DocumentScan;
use App\Services\PdfBuilderService;
use Illuminate\Http\Response;
use Illuminate\Support\Str;
use Inertia\Inertia;
use Inertia\Response as InertiaResponse;

class SharedDocumentController extends Controller
{
    public function __construct(private readonly PdfBuilderService $pdfBuilder) {}

    public function show(string $token): InertiaResponse
    {
        $scan = $this->findActiveShare($token);

        if (! $scan) {
            return Inertia::render('shared-document', [
                'expired' => true,
                'document' => null,
            ]);
        }

        $data = $scan->toFrontendArray();

        // Expose only cropped pages, title, OCR text, and public download URLs (never owner or uncropped desk image)
        return Inertia::render('shared-document', [
            'expired' => false,
            'document' => [
                'title' => $data['title'],
                'folder' => $data['folder'],
                'tags' => $data['tags'],
                'ocr_language' => $data['ocr_language'],
                'word_count' => $data['word_count'],
                'char_count' => $data['char_count'],
                'cropped_file_size_human' => $data['cropped_file_size_human'],
                'page_count' => $data['page_count'],
                'extracted_text' => $data['extracted_text'],
                'share_expires_at_human' => $data['share_expires_at_human'],
                'created_at_human' => $data['created_at_human'],
                'pdf_url' => route('shared.pdf', $token),
                'txt_url' => route('shared.txt', $token),
                'pages' => array_map(
                    fn (array $page) => [
                        'page_number' => $page['page_number'],
                        'cropped_image_url' => $page['cropped_image_url'],
                        'cropped_file_size_human' => $page['cropped_file_size_human'],
                    ],
                    $data['pages'],
                ),
            ],
        ]);
    }

    public function downloadPdf(string $token): Response
    {
        $scan = $this->findActiveShare($token);
        abort_if(! $scan, 404, 'This share link has expired or been revoked.');

        $pdf = $this->pdfBuilder->buildFromPublicPaths($scan->allCroppedImagePaths(), $scan->title);
        $slug = Str::slug($scan->title) ?: 'scanned-document';

        return response($pdf, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => "attachment; filename=\"{$slug}.pdf\"",
        ]);
    }

    public function downloadTxt(string $token): Response
    {
        $scan = $this->findActiveShare($token);
        abort_if(! $scan, 404, 'This share link has expired or been revoked.');

        $slug = Str::slug($scan->title) ?: 'scanned-document';
        $content = (string) ($scan->extracted_text ?? '');

        return response($content, 200, [
            'Content-Type' => 'text/plain; charset=UTF-8',
            'Content-Disposition' => "attachment; filename=\"{$slug}.txt\"",
        ]);
    }

    private function findActiveShare(string $token): ?DocumentScan
    {
        if (strlen($token) < 16) {
            return null;
        }

        $scan = DocumentScan::with('pages')->where('share_token', $token)->first();
        if (! $scan || ! $scan->hasActiveShare()) {
            return null;
        }

        return $scan;
    }
}
