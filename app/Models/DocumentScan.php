<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\Storage;

class DocumentScan extends Model
{
    use HasFactory;

    /**
     * @var list<string>
     */
    protected $fillable = [
        'user_id',
        'title',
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
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'crop_corners' => 'array',
            'ocr_confidence' => 'float',
            'word_count' => 'integer',
            'char_count' => 'integer',
            'processing_ms' => 'integer',
        ];
    }

    public function user(): BelongsTo
    {
        return $this->belongsTo(User::class);
    }

    /**
     * Serialize document scan for Inertia frontend props.
     *
     * @return array<string, mixed>
     */
    public function toFrontendArray(): array
    {
        $originalSize = $this->fileSize($this->original_image_path);
        $croppedSize = $this->fileSize($this->cropped_image_path);

        return [
            'id' => $this->id,
            'title' => $this->title,
            'original_filename' => $this->original_filename,
            'original_image_url' => $this->publicAssetUrl($this->original_image_path),
            'cropped_image_url' => $this->publicAssetUrl($this->cropped_image_path),
            'original_file_size' => $originalSize,
            'cropped_file_size' => $croppedSize,
            'original_file_size_human' => $this->formatFileSize($originalSize),
            'cropped_file_size_human' => $this->formatFileSize($croppedSize),
            'crop_corners' => $this->crop_corners,
            'enhancement_mode' => $this->enhancement_mode,
            'extracted_text' => $this->extracted_text ?? '',
            'ocr_confidence' => $this->ocr_confidence,
            'word_count' => $this->word_count,
            'char_count' => $this->char_count,
            'ocr_language' => $this->ocr_language,
            'processing_ms' => $this->processing_ms,
            'status' => $this->status,
            'created_at' => $this->created_at?->toIso8601String(),
            'created_at_human' => $this->created_at?->diffForHumans(),
        ];
    }

    private function publicAssetUrl(string $path): string
    {
        if (config('filesystems.disks.public.driver') === 'local') {
            return '/storage/'.ltrim($path, '/');
        }

        return Storage::disk('public')->url($path);
    }

    private function fileSize(?string $path): ?int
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

    private function formatFileSize(?int $bytes): ?string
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
