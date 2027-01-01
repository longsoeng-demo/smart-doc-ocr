<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Database\Eloquent\Relations\HasMany;
use Illuminate\Support\Facades\Storage;

class DocumentScan extends Model
{
    use HasFactory;

    /**
     * Built-in suggested folder categories.
     *
     * @var list<string>
     */
    public const DEFAULT_FOLDERS = [
        'Invoices',
        'Receipts',
        'ID Cards',
        'Contracts',
    ];

    /**
     * @var list<string>
     */
    protected $fillable = [
        'user_id',
        'title',
        'folder',
        'tags',
        'is_favorite',
        'original_filename',
        'original_image_path',
        'cropped_image_path',
        'crop_corners',
        'enhancement_mode',
        'extracted_text',
        'ocr_confidence',
        'word_count',
        'char_count',
        'ocr_language',
        'processing_ms',
        'status',
        'share_token',
        'share_expires_at',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'tags' => 'array',
            'is_favorite' => 'boolean',
            'crop_corners' => 'array',
            'ocr_confidence' => 'float',
            'word_count' => 'integer',
            'char_count' => 'integer',
            'processing_ms' => 'integer',
            'share_expires_at' => 'datetime',
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    public function pages(): HasMany
    {
        return $this->hasMany(DocumentScanPage::class)->orderBy('page_number');
    }

    public function hasActiveShare(): bool
    {
        if (! $this->share_token) {
            return false;
        }

        if ($this->share_expires_at !== null && $this->share_expires_at->isPast()) {
            return false;
        }

        return true;
    }

    /**
     * Ensure this scan has page 1 seeded in document_scan_pages before multi-page mutations.
     */
    public function ensurePagesSeeded(): void
    {
        if ($this->pages()->exists()) {
            return;
        }

        $this->pages()->create([
            'page_number' => 1,
            'original_image_path' => $this->original_image_path,
            'cropped_image_path' => $this->cropped_image_path,
            'crop_corners' => $this->crop_corners,
            'enhancement_mode' => $this->enhancement_mode ?? 'enhance',
            'extracted_text' => $this->extracted_text,
            'ocr_confidence' => $this->ocr_confidence,
            'word_count' => $this->word_count ?? 0,
            'char_count' => $this->char_count ?? 0,
        ]);
    }

    /**
     * Sync primary thumbnail, combined OCR text, and aggregate stats from ordered pages.
     */
    public function syncFromPages(): void
    {
        $pages = $this->pages()->orderBy('page_number')->get();
        if ($pages->isEmpty()) {
            return;
        }

        // Normalize sequential page numbers 1..N
        foreach ($pages as $index => $page) {
            $expected = $index + 1;
            if ($page->page_number !== $expected) {
                $page->update(['page_number' => $expected]);
            }
        }

        $first = $pages->first();
        $texts = $pages
            ->map(fn (DocumentScanPage $p) => trim((string) ($p->extracted_text ?? '')))
            ->filter(fn (string $t) => $t !== '')
            ->values();

        if ($pages->count() === 1) {
            $combinedText = $texts->first() ?? '';
        } else {
            $combinedText = $pages
                ->map(function (DocumentScanPage $p) {
                    $t = trim((string) ($p->extracted_text ?? ''));

                    return $t === '' ? null : "--- Page {$p->page_number} ---\n{$t}";
                })
                ->filter()
                ->implode("\n\n");
        }

        $wordCount = $combinedText === '' ? 0 : count(preg_split('/\s+/u', $combinedText, -1, PREG_SPLIT_NO_EMPTY));
        $confidences = $pages->pluck('ocr_confidence')->filter(fn ($v) => $v !== null);
        $avgConfidence = $confidences->isNotEmpty() ? round((float) $confidences->avg(), 1) : null;

        $this->update([
            'original_image_path' => $first->original_image_path,
            'cropped_image_path' => $first->cropped_image_path,
            'crop_corners' => $first->crop_corners,
            'enhancement_mode' => $first->enhancement_mode,
            'extracted_text' => $combinedText,
            'word_count' => $wordCount,
            'char_count' => mb_strlen($combinedText),
            'ocr_confidence' => $avgConfidence,
        ]);
    }

    /**
     * Ordered list of cropped image storage paths for PDF export.
     *
     * @return list<string>
     */
    public function allCroppedImagePaths(): array
    {
        $pages = $this->relationLoaded('pages')
            ? $this->pages->sortBy('page_number')
            : $this->pages()->orderBy('page_number')->get();

        if ($pages->isNotEmpty()) {
            return $pages->pluck('cropped_image_path')->filter()->values()->all();
        }

        return $this->cropped_image_path ? [$this->cropped_image_path] : [];
    }

    /**
     * Serialize document scan for Inertia frontend props.
     *
     * @return array<string, mixed>
     */
    public function toFrontendArray(): array
    {
        $originalSize = self::fileSizeForPath($this->original_image_path);
        $croppedSize = self::fileSizeForPath($this->cropped_image_path);

        $pages = $this->relationLoaded('pages')
            ? $this->pages->sortBy('page_number')->values()
            : $this->pages()->orderBy('page_number')->get();

        $pagesArray = $pages->isNotEmpty()
            ? $pages->map(fn (DocumentScanPage $page) => $page->toFrontendArray())->values()->all()
            : [[
                'id' => 0,
                'page_number' => 1,
                'original_image_url' => self::publicAssetUrlForPath($this->original_image_path),
                'cropped_image_url' => self::publicAssetUrlForPath($this->cropped_image_path),
                'original_file_size' => $originalSize,
                'cropped_file_size' => $croppedSize,
                'original_file_size_human' => self::formatFileSize($originalSize),
                'cropped_file_size_human' => self::formatFileSize($croppedSize),
                'crop_corners' => $this->crop_corners,
                'enhancement_mode' => $this->enhancement_mode,
                'extracted_text' => $this->extracted_text ?? '',
                'ocr_confidence' => $this->ocr_confidence,
                'word_count' => $this->word_count,
                'char_count' => $this->char_count,
            ]];

        $totalCroppedSize = collect($pagesArray)
            ->pluck('cropped_file_size')
            ->filter(fn ($v) => is_int($v))
            ->sum();

        $effectiveCroppedSize = $pages->count() > 1 && $totalCroppedSize > 0 ? $totalCroppedSize : $croppedSize;
        $isShared = $this->hasActiveShare();

        return [
            'id' => $this->id,
            'title' => $this->title,
            'folder' => $this->folder,
            'tags' => array_values(array_filter(is_array($this->tags) ? $this->tags : [])),
            'is_favorite' => (bool) $this->is_favorite,
            'original_filename' => $this->original_filename,
            'original_image_url' => self::publicAssetUrlForPath($this->original_image_path),
            'cropped_image_url' => self::publicAssetUrlForPath($this->cropped_image_path),
            'original_file_size' => $originalSize,
            'cropped_file_size' => $effectiveCroppedSize,
            'original_file_size_human' => self::formatFileSize($originalSize),
            'cropped_file_size_human' => self::formatFileSize($effectiveCroppedSize),
            'page_count' => count($pagesArray),
            'pages' => $pagesArray,
            'crop_corners' => $this->crop_corners,
            'enhancement_mode' => $this->enhancement_mode,
            'extracted_text' => $this->extracted_text ?? '',
            'ocr_confidence' => $this->ocr_confidence,
            'word_count' => $this->word_count,
            'char_count' => $this->char_count,
            'ocr_language' => $this->ocr_language,
            'processing_ms' => $this->processing_ms,
            'status' => $this->status,
            'is_shared' => $isShared,
            'share_token' => $isShared ? $this->share_token : null,
            'share_url' => $isShared ? route('shared.show', $this->share_token) : null,
            'share_expires_at' => $isShared ? $this->share_expires_at?->toIso8601String() : null,
            'share_expires_at_human' => $isShared
                ? ($this->share_expires_at ? $this->share_expires_at->diffForHumans() : 'Never')
                : null,
            'created_at' => $this->created_at?->toIso8601String(),
            'created_at_human' => $this->created_at?->diffForHumans(),
        ];
    }

    public static function publicAssetUrlForPath(string $path): string
    {
        if (config('filesystems.disks.public.driver') === 'local') {
            return '/storage/'.ltrim($path, '/');
        }

        return Storage::disk('public')->url($path);
    }

    public static function fileSizeForPath(?string $path): ?int
    {
        if (! $path) {
            return null;
        }

        try {
            $disk = Storage::disk('public');
            if (! $disk->exists($path)) {
                return null;
            }

            return $disk->size($path);
        } catch (\Throwable) {
            return null;
        }
    }

    public static function formatFileSize(?int $bytes): ?string
    {
        if ($bytes === null || $bytes < 0) {
            return null;
        }

        if ($bytes < 1024) {
            return $bytes.' B';
        }

        if ($bytes < 1024 * 1024) {
            $kb = $bytes / 1024;

            return ($kb >= 100 ? (string) round($kb) : (string) round($kb, 1)).' KB';
        }

        return round($bytes / (1024 * 1024), 2).' MB';
    }
}
