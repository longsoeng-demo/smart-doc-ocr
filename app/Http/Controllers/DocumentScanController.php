<?php

namespace App\Http\Controllers;

use App\Models\DocumentScan;
use App\Models\DocumentScanPage;
use App\Services\OcrService;
use App\Services\PdfBuilderService;
use Illuminate\Http\JsonResponse;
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
    public function __construct(
        private readonly OcrService $ocrService,
        private readonly PdfBuilderService $pdfBuilder,
    ) {}

    public function index(Request $request): InertiaResponse
    {
        $user = $request->user();
        $search = trim((string) $request->query('search', ''));
        $folder = trim((string) $request->query('folder', ''));
        $favoriteOnly = $request->boolean('favorite');
        $tag = trim((string) $request->query('tag', ''));

        $query = $user->documentScans()
            ->with('pages')
            ->orderByDesc('is_favorite')
            ->latest();

        if ($search !== '') {
            $query->where(function ($builder) use ($search) {
                $builder
                    ->where('title', 'like', "%{$search}%")
                    ->orWhere('extracted_text', 'like', "%{$search}%")
                    ->orWhere('original_filename', 'like', "%{$search}%")
                    ->orWhere('folder', 'like', "%{$search}%");
            });
        }

        if ($folder !== '') {
            $query->where('folder', $folder);
        }

        if ($favoriteOnly) {
            $query->where('is_favorite', true);
        }

        if ($tag !== '') {
            $query->whereJsonContains('tags', $tag);
        }

        $scans = $query->limit(60)->get();

        $allUserScans = $user->documentScans();
        $totalScans = (clone $allUserScans)->count();
        $totalWords = (int) (clone $allUserScans)->sum('word_count');
        $avgConfidence = (clone $allUserScans)->whereNotNull('ocr_confidence')->avg('ocr_confidence');
        $favoritesCount = (clone $allUserScans)->where('is_favorite', true)->count();

        $folderCounts = (clone $allUserScans)
            ->whereNotNull('folder')
            ->where('folder', '!=', '')
            ->selectRaw('folder, COUNT(*) as count')
            ->groupBy('folder')
            ->orderBy('folder')
            ->pluck('count', 'folder')
            ->all();

        $allFolderNames = collect(DocumentScan::DEFAULT_FOLDERS)
            ->merge(array_keys($folderCounts))
            ->unique()
            ->values()
            ->map(fn (string $name) => [
                'name' => $name,
                'count' => (int) ($folderCounts[$name] ?? 0),
            ])
            ->all();

        return Inertia::render('dashboard', [
            'scans' => $scans->map(fn (DocumentScan $scan) => $scan->toFrontendArray())->values(),
            'filters' => [
                'search' => $search,
                'folder' => $folder,
                'favorite' => $favoriteOnly,
                'tag' => $tag,
            ],
            'folders' => $allFolderNames,
            'favoritesCount' => $favoritesCount,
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

    public function store(Request $request): RedirectResponse|JsonResponse
    {
        $validated = $request->validate([
            'original_image' => ['required', 'image', 'max:15360'],
            'cropped_image' => ['required', 'image', 'max:15360'],
            'title' => ['nullable', 'string', 'max:120'],
            'folder' => ['nullable', 'string', 'max:60'],
            'tags' => ['nullable', 'string', 'max:500'],
            'crop_corners' => ['nullable', 'string', 'max:2048'],
            'enhancement_mode' => ['nullable', 'in:original,enhance,bw'],
            'ocr_language' => ['nullable', 'string', 'max:32'],
        ]);

        $user = $request->user();
        $folderPath = "documents/{$user->id}";

        $originalFile = $request->file('original_image');
        $croppedFile = $request->file('cropped_image');

        $originalPath = $originalFile->store($folderPath, 'public');
        $croppedPath = $croppedFile->store($folderPath, 'public');

        $corners = $this->decodeCorners($validated['crop_corners'] ?? null);

        $language = $validated['ocr_language'] ?? $this->ocrService->defaultLanguage();
        $croppedAbsolutePath = Storage::disk('public')->path($croppedPath);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $language);

        $title = trim((string) ($validated['title'] ?? ''));
        if ($title === '') {
            $title = $this->ocrService->suggestTitle($ocr['text'], $originalFile->getClientOriginalName());
        }

        $categoryFolder = trim((string) ($validated['folder'] ?? ''));
        $tags = $this->normalizeTags($validated['tags'] ?? null);

        $scan = $user->documentScans()->create([
            'title' => $title,
            'folder' => $categoryFolder !== '' ? $categoryFolder : null,
            'tags' => $tags,
            'original_filename' => $originalFile->getClientOriginalName(),
            'original_image_path' => $originalPath,
            'cropped_image_path' => $croppedPath,
            'crop_corners' => $corners,
            'enhancement_mode' => $validated['enhancement_mode'] ?? 'enhance',
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
            'ocr_language' => $ocr['language'],
            'processing_ms' => $ocr['processing_ms'],
            'status' => $ocr['status'],
        ]);

        // Seed page 1 so multi-page operations work seamlessly
        $scan->pages()->create([
            'page_number' => 1,
            'original_image_path' => $originalPath,
            'cropped_image_path' => $croppedPath,
            'crop_corners' => $corners,
            'enhancement_mode' => $validated['enhancement_mode'] ?? 'enhance',
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
        ]);

        if ($request->wantsJson()) {
            $scan->load('pages');

            return response()->json([
                'scan' => $scan->toFrontendArray(),
            ], 201);
        }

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
            'folder' => ['nullable', 'string', 'max:60'],
            'tags' => ['nullable', 'array', 'max:12'],
            'tags.*' => ['string', 'max:32'],
            'is_favorite' => ['nullable', 'boolean'],
        ]);

        $text = trim((string) ($validated['extracted_text'] ?? ''));
        $wordCount = $text === '' ? 0 : count(preg_split('/\s+/u', $text, -1, PREG_SPLIT_NO_EMPTY));

        $payload = [
            'title' => trim($validated['title']),
            'extracted_text' => $text,
            'word_count' => $wordCount,
            'char_count' => mb_strlen($text),
        ];

        if ($request->has('folder')) {
            $folder = trim((string) ($validated['folder'] ?? ''));
            $payload['folder'] = $folder !== '' ? $folder : null;
        }

        if ($request->has('tags')) {
            $payload['tags'] = $this->normalizeTagsArray($validated['tags'] ?? []);
        }

        if ($request->has('is_favorite')) {
            $payload['is_favorite'] = (bool) $validated['is_favorite'];
        }

        $documentScan->update($payload);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function toggleFavorite(DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $documentScan->update([
            'is_favorite' => ! $documentScan->is_favorite,
        ]);

        return redirect()
            ->back()
            ->with('activeScanId', $documentScan->id);
    }

    public function addPage(Request $request, DocumentScan $documentScan): RedirectResponse|JsonResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'original_image' => ['required', 'image', 'max:15360'],
            'cropped_image' => ['required', 'image', 'max:15360'],
            'crop_corners' => ['nullable', 'string', 'max:2048'],
            'enhancement_mode' => ['nullable', 'in:original,enhance,bw'],
            'ocr_language' => ['nullable', 'string', 'max:32'],
        ]);

        $documentScan->ensurePagesSeeded();

        $user = $request->user();
        $folderPath = "documents/{$user->id}";

        $originalPath = $request->file('original_image')->store($folderPath, 'public');
        $croppedPath = $request->file('cropped_image')->store($folderPath, 'public');
        $corners = $this->decodeCorners($validated['crop_corners'] ?? null);

        $language = $validated['ocr_language'] ?? $documentScan->ocr_language ?? $this->ocrService->defaultLanguage();
        $croppedAbsolutePath = Storage::disk('public')->path($croppedPath);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $language);

        $nextPageNumber = ((int) $documentScan->pages()->max('page_number')) + 1;

        $documentScan->pages()->create([
            'page_number' => $nextPageNumber,
            'original_image_path' => $originalPath,
            'cropped_image_path' => $croppedPath,
            'crop_corners' => $corners,
            'enhancement_mode' => $validated['enhancement_mode'] ?? 'enhance',
            'extracted_text' => $ocr['text'],
            'ocr_confidence' => $ocr['confidence'],
            'word_count' => $ocr['word_count'],
            'char_count' => $ocr['char_count'],
        ]);

        $documentScan->syncFromPages();

        if ($request->wantsJson()) {
            $documentScan->refresh()->load('pages');

            return response()->json([
                'scan' => $documentScan->toFrontendArray(),
            ], 201);
        }

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function reorderPages(Request $request, DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'page_ids' => ['required', 'array', 'min:2'],
            'page_ids.*' => ['integer'],
        ]);

        $documentScan->ensurePagesSeeded();

        $pagesById = $documentScan->pages()->get()->keyBy('id');
        $order = 1;

        foreach ($validated['page_ids'] as $pageId) {
            /** @var DocumentScanPage|null $page */
            $page = $pagesById->get((int) $pageId);
            if ($page) {
                $page->update(['page_number' => $order++]);
            }
        }

        $documentScan->syncFromPages();

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function deletePage(DocumentScan $documentScan, DocumentScanPage $page): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        abort_if($page->document_scan_id !== $documentScan->id, 404);

        $totalPages = $documentScan->pages()->count();
        if ($totalPages <= 1) {
            return redirect()
                ->route('dashboard')
                ->with('activeScanId', $documentScan->id);
        }

        $origPath = $page->original_image_path;
        $cropPath = $page->cropped_image_path;

        $page->delete();
        $documentScan->syncFromPages();

        $disk = Storage::disk('public');
        if ($origPath && $origPath !== $documentScan->original_image_path) {
            $disk->delete($origPath);
        }
        if ($cropPath && $cropPath !== $documentScan->cropped_image_path) {
            $disk->delete($cropPath);
        }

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
            'page_id' => ['nullable', 'integer'],
        ]);

        $user = $request->user();
        $newCroppedPath = $request->file('cropped_image')->store("documents/{$user->id}", 'public');

        $targetPage = null;
        if (! empty($validated['page_id'])) {
            $targetPage = $documentScan->pages()->whereKey((int) $validated['page_id'])->first();
        } elseif ($documentScan->pages()->exists()) {
            $targetPage = $documentScan->pages()->orderBy('page_number')->first();
        }

        $oldCroppedPath = $targetPage ? $targetPage->cropped_image_path : $documentScan->cropped_image_path;

        $corners = $this->decodeCorners($validated['crop_corners'] ?? null)
            ?? ($targetPage ? $targetPage->crop_corners : $documentScan->crop_corners);

        $language = $validated['ocr_language'] ?? $documentScan->ocr_language ?? $this->ocrService->defaultLanguage();
        $croppedAbsolutePath = Storage::disk('public')->path($newCroppedPath);
        $ocr = $this->ocrService->extractText($croppedAbsolutePath, $language);
        $mode = $validated['enhancement_mode'] ?? ($targetPage ? $targetPage->enhancement_mode : $documentScan->enhancement_mode);

        if ($targetPage) {
            $targetPage->update([
                'cropped_image_path' => $newCroppedPath,
                'crop_corners' => $corners,
                'enhancement_mode' => $mode,
                'extracted_text' => $ocr['text'],
                'ocr_confidence' => $ocr['confidence'],
                'word_count' => $ocr['word_count'],
                'char_count' => $ocr['char_count'],
            ]);
            $documentScan->update([
                'ocr_language' => $ocr['language'],
                'processing_ms' => $ocr['processing_ms'],
                'status' => $ocr['status'],
            ]);
            $documentScan->syncFromPages();
        } else {
            $documentScan->update([
                'cropped_image_path' => $newCroppedPath,
                'crop_corners' => $corners,
                'enhancement_mode' => $mode,
                'extracted_text' => $ocr['text'],
                'ocr_confidence' => $ocr['confidence'],
                'word_count' => $ocr['word_count'],
                'char_count' => $ocr['char_count'],
                'ocr_language' => $ocr['language'],
                'processing_ms' => $ocr['processing_ms'],
                'status' => $ocr['status'],
            ]);
        }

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

        $pages = $documentScan->pages()->orderBy('page_number')->get();

        if ($pages->count() > 1) {
            $totalMs = 0;
            $resolvedLang = $validated['ocr_language'];
            $status = 'completed';

            foreach ($pages as $page) {
                $ocr = $this->ocrService->extractText(
                    Storage::disk('public')->path($page->cropped_image_path),
                    $validated['ocr_language'],
                );
                $page->update([
                    'extracted_text' => $ocr['text'],
                    'ocr_confidence' => $ocr['confidence'],
                    'word_count' => $ocr['word_count'],
                    'char_count' => $ocr['char_count'],
                ]);
                $totalMs += (int) ($ocr['processing_ms'] ?? 0);
                $resolvedLang = $ocr['language'];
                if ($ocr['status'] === 'failed') {
                    $status = 'failed';
                }
            }

            $documentScan->update([
                'ocr_language' => $resolvedLang,
                'processing_ms' => $totalMs,
                'status' => $status,
            ]);
            $documentScan->syncFromPages();
        } else {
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

            if ($pages->isNotEmpty()) {
                $pages->first()->update([
                    'extracted_text' => $ocr['text'],
                    'ocr_confidence' => $ocr['confidence'],
                    'word_count' => $ocr['word_count'],
                    'char_count' => $ocr['char_count'],
                ]);
            }
        }

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function createShare(Request $request, DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $validated = $request->validate([
            'expires_in' => ['required', 'in:24h,7d,30d,never'],
        ]);

        $expiresAt = match ($validated['expires_in']) {
            '24h' => now()->addHours(24),
            '7d' => now()->addDays(7),
            '30d' => now()->addDays(30),
            'never' => null,
        };

        $documentScan->update([
            'share_token' => $documentScan->share_token ?: Str::random(40),
            'share_expires_at' => $expiresAt,
        ]);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function revokeShare(DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('update', $documentScan);

        $documentScan->update([
            'share_token' => null,
            'share_expires_at' => null,
        ]);

        return redirect()
            ->route('dashboard')
            ->with('activeScanId', $documentScan->id);
    }

    public function downloadPdf(DocumentScan $documentScan): Response
    {
        Gate::authorize('view', $documentScan);

        $pdf = $this->pdfBuilder->buildFromPublicPaths($documentScan->allCroppedImagePaths(), $documentScan->title);
        $slug = Str::slug($documentScan->title) ?: 'scanned-document';

        return response($pdf, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => "attachment; filename=\"{$slug}.pdf\"",
        ]);
    }

    public function exportCombinedPdf(Request $request): Response
    {
        $validated = $request->validate([
            'scan_ids' => ['required', 'array', 'min:1', 'max:50'],
            'scan_ids.*' => ['integer'],
            'title' => ['nullable', 'string', 'max:120'],
        ]);

        $user = $request->user();
        $scansById = $user->documentScans()
            ->with('pages')
            ->whereIn('id', $validated['scan_ids'])
            ->get()
            ->keyBy('id');

        $paths = [];
        foreach ($validated['scan_ids'] as $id) {
            /** @var DocumentScan|null $scan */
            $scan = $scansById->get((int) $id);
            if ($scan) {
                array_push($paths, ...$scan->allCroppedImagePaths());
            }
        }

        abort_if($paths === [], 422, 'No valid documents selected for PDF export.');

        $title = trim((string) ($validated['title'] ?? 'Combined Documents')) ?: 'Combined Documents';
        $pdf = $this->pdfBuilder->buildFromPublicPaths($paths, $title);
        $slug = Str::slug($title) ?: 'combined-documents';

        return response($pdf, 200, [
            'Content-Type' => 'application/pdf',
            'Content-Disposition' => "attachment; filename=\"{$slug}.pdf\"",
        ]);
    }

    public function destroy(DocumentScan $documentScan): RedirectResponse
    {
        Gate::authorize('delete', $documentScan);

        $pathsToDelete = collect([
            $documentScan->original_image_path,
            $documentScan->cropped_image_path,
        ]);

        foreach ($documentScan->pages()->get() as $page) {
            $pathsToDelete->push($page->original_image_path, $page->cropped_image_path);
        }

        $uniquePaths = $pathsToDelete->filter()->unique()->values()->all();
        if ($uniquePaths !== []) {
            Storage::disk('public')->delete($uniquePaths);
        }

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

    /**
     * @return list<array<string, mixed>>|null
     */
    private function decodeCorners(?string $raw): ?array
    {
        if (! $raw) {
            return null;
        }

        $decoded = json_decode($raw, true);
        if (is_array($decoded) && count($decoded) === 4) {
            return $decoded;
        }

        return null;
    }

    /**
     * @return list<string>
     */
    private function normalizeTags(?string $raw): array
    {
        if (! $raw) {
            return [];
        }

        $decoded = json_decode($raw, true);
        if (is_array($decoded)) {
            return $this->normalizeTagsArray($decoded);
        }

        return $this->normalizeTagsArray(explode(',', $raw));
    }

    /**
     * @param  array<int, mixed>  $tags
     * @return list<string>
     */
    private function normalizeTagsArray(array $tags): array
    {
        return collect($tags)
            ->map(fn ($tag) => trim(mb_substr((string) $tag, 0, 32)))
            ->filter(fn (string $tag) => $tag !== '')
            ->unique()
            ->take(12)
            ->values()
            ->all();
    }
}
