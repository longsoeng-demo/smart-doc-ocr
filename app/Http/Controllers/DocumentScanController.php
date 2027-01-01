<?php

namespace App\Http\Controllers;

use App\Models\DocumentScan;
use App\Services\OcrService;
use Illuminate\Http\RedirectResponse;
use Illuminate\Http\Request;
use Illuminate\Http\Response;
use Illuminate\Support\Facades\Gate;
use Illuminate\Support\Facades\Storage;
use Illuminate\Support\Str;
use Inertia\Inertia;
use Inertia\Response as InertiaResponse;

class DocumentScanController extends Controller
{
    public function __construct(private readonly OcrService $ocrService) {}

    public function index(Request $request): InertiaResponse
    {
        $user = $request->user();
        $search = trim((string) $request->query('search', ''));

        $query = $user->documentScans()->latest();

        if ($search !== '') {
            $query->where(function ($builder) use ($search) {
                $builder
                    ->where('title', 'like', "%{$search}%")
                    ->orWhere('extracted_text', 'like', "%{$search}%")
                    ->orWhere('original_filename', 'like', "%{$search}%");
            });
        }

        $scans = $query->limit(50)->get();

        $allUserScans = $user->documentScans();
        $totalScans = (clone $allUserScans)->count();
        $totalWords = (int) (clone $allUserScans)->sum('word_count');
        $avgConfidence = (clone $allUserScans)->whereNotNull('ocr_confidence')->avg('ocr_confidence');

        return Inertia::render('dashboard', [
            'scans' => $scans->map(fn (DocumentScan $scan) => $scan->toFrontendArray())->values(),
            'filters' => [
                'search' => $search,
            ],
            'stats' => [
                'totalScans' => $totalScans,
                'totalWords' => $totalWords,
                'avgConfidence' => $avgConfidence !== null ? round((float) $avgConfidence, 1) : null,
            ],
            'ocrStatus' => [
                'available' => $this->ocrService->isAvailable(),
                'languages' => $this->ocrService->availableLanguages(),
                'languageOptions' => $this->ocrService->languageOptions(),
                'defaultLanguage' => $this->ocrService->defaultLanguage(),
                'khmerInstalled' => $this->ocrService->hasKhmer(),
            ],
            'activeScanId' => $request->session()->get('activeScanId'),
        ]);
    }

    public function store(Request $request): RedirectResponse
    {
        $validated = $request->validate([
            'original_image' => ['required', 'image', 'max:15360'],
            'cropped_image' => ['required', 'image', 'max:15360'],
            'title' => ['nullable', 'string', 'max:120'],
            'crop_corners' => ['nullable', 'string', 'max:2048'],
            'enhancement_mode' => ['nullable', 'in:original,enhance,bw'],
            'ocr_language' => ['nullable', 'string', 'max:32'],
        ]);

        $user = $request->user();
        $folder = "documents/{$user->id}";

        $originalFile = $request->file('original_image');
        $croppedFile = $request->file('cropped_image');

        $originalPath = $originalFile->store($folder, 'public');
        $croppedPath = $croppedFile->store($folder, 'public');

        $corners = null;
        if (! empty($validated['crop_corners'])) {
            $decoded = json_decode($validated['crop_corners'], true);
            if (is_array($decoded) && count($decoded) === 4) {
                $corners = $decoded;
            }
        }

        $language = $validated['ocr_language'] ?? $this->ocrService->defaultLanguage();
        $croppedAbsolutePath = Storage::disk('public')->path($croppedPath);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $language);

        $title = trim((string) ($validated['title'] ?? ''));
        if ($title === '') {
            $title = $this->ocrService->suggestTitle($ocr['text'], $originalFile->getClientOriginalName());
        }

        $scan = $user->documentScans()->create([
            'title' => $title,
            'original_filename' => $originalFile->getClientOriginalName(),
            'original_image_path' => $originalPath,
            'cropped_image_path' => $croppedPath,
            'crop_corners' => $corners,
            'enhancement_mode' => $validated['enhancement_mode'] ?? 'original',
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
            'ocr_language' => $ocr['language'],
            'processing_ms' => $ocr['processing_ms'],
            'status' => $ocr['status'],
        ]);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $scan->id);
    }

    public function update(Request $request, DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'title' => ['required', 'string', 'max:120'],
            'extracted_text' => ['nullable', 'string', 'max:200000'],
        ]);

        $text = trim((string) ($validated['extracted_text'] ?? ''));
        $wordCount = $text === '' ? 0 : count(preg_split('/\s+/u', $text, -1, PREG_SPLIT_NO_EMPTY));

        $documentScan->update([
            'title' => trim($validated['title']),
            'extracted_text' => $text,
            'word_count' => $wordCount,
            'char_count' => mb_strlen($text),
        ]);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function recrop(Request $request, DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'cropped_image' => ['required', 'image', 'max:15360'],
            'crop_corners' => ['nullable', 'string', 'max:2048'],
            'enhancement_mode' => ['nullable', 'in:original,enhance,bw'],
            'ocr_language' => ['nullable', 'string', 'max:32'],
        ]);

        $user = $request->user();
        $newCroppedPath = $request->file('cropped_image')->store("documents/{$user->id}", 'public');

        $oldCroppedPath = $documentScan->cropped_image_path;

        $corners = $documentScan->crop_corners;
        if (! empty($validated['crop_corners'])) {
            $decoded = json_decode($validated['crop_corners'], true);
            if (is_array($decoded) && count($decoded) === 4) {
                $corners = $decoded;
            }
        }

        $language = $validated['ocr_language'] ?? $documentScan->ocr_language ?? $this->ocrService->defaultLanguage();
        $croppedAbsolutePath = Storage::disk('public')->path($newCroppedPath);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $language);

        $documentScan->update([
            'cropped_image_path' => $newCroppedPath,
            'crop_corners' => $corners,
            'enhancement_mode' => $validated['enhancement_mode'] ?? $documentScan->enhancement_mode,
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
            'ocr_language' => $ocr['language'],
            'processing_ms' => $ocr['processing_ms'],
            'status' => $ocr['status'],
        ]);

        if ($oldCroppedPath && $oldCroppedPath !== $newCroppedPath) {
            Storage::disk('public')->delete($oldCroppedPath);
        }

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function reOcr(Request $request, DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'ocr_language' => ['required', 'string', 'max:32'],
        ]);

        $croppedAbsolutePath = Storage::disk('public')->path($documentScan->cropped_image_path);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $validated['ocr_language']);

        $documentScan->update([
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
            'ocr_language' => $ocr['language'],
            'processing_ms' => $ocr['processing_ms'],
            'status' => $ocr['status'],
        ]);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function destroy(DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('delete', $documentScan);

        Storage::disk('public')->delete([
            $documentScan->original_image_path,
            $documentScan->cropped_image_path,
        ]);

        $documentScan->delete();

        return redirect()->route('dashboard');
    }

    public function download(DocumentScan $documentScan): Response
    {
        Gate::authorize('view', $documentScan);

        $slug = Str::slug($documentScan->title) ?: 'scanned-document';
        $content = (string) ($documentScan->extracted_text ?? '');

        return response($content, 200, [
            'Content-Type' => 'text/plain; charset=UTF-8',
            'Content-Disposition' => "attachment; filename=\"{$slug}.txt\"",
        ]);
    }
}
