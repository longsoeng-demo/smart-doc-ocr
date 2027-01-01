<?php

namespace App\Models;

use Illuminate\Database\Eloquent\Factories\HasFactory;
use Illuminate\Database\Eloquent\Model;
use Illuminate\Database\Eloquent\Relations\BelongsTo;
use Illuminate\Support\Facades\Storage;

class DocumentScanPage extends Model
{
    use HasFactory;

    /**
     * @var list<string>
     */
    protected $fillable = [
        'document_scan_id',
        'page_number',
        'original_image_path',
        'cropped_image_path',
        'crop_corners',
        'enhancement_mode',
        'extracted_text',
        'ocr_confidence',
        'word_count',
        'char_count',
    ];

    /**
     * @return array<string, string>
     */
    protected function casts(): array
    {
        return [
            'page_number' => 'integer',
            'crop_corners' => 'array',
            'ocr_confidence' => 'float',
            'word_count' => 'integer',
            'char_count' => 'integer',
        ];
    }

    public function documentScan(): BelongsTo
    {
        return $this->belongsTo(DocumentScan::class);
    }

    /**
     * @return array<string, mixed>
     */
    public function toFrontendArray(): array
    {
        $croppedSize = DocumentScan::fileSizeForPath($this->cropped_image_path);
        $originalSize = DocumentScan::fileSizeForPath($this->original_image_path);

        return [
            'id' => $this->id,
            'page_number' => $this->page_number,
            'original_image_url' => DocumentScan::publicAssetUrlForPath($this->original_image_path),
            'cropped_image_url' => DocumentScan::publicAssetUrlForPath($this->cropped_image_path),
            'original_file_size' => $originalSize,
            'cropped_file_size' => $croppedSize,
            'original_file_size_human' => DocumentScan::formatFileSize($originalSize),
            'cropped_file_size_human' => DocumentScan::formatFileSize($croppedSize),
            'crop_corners' => $this->crop_corners,
            'enhancement_mode' => $this->enhancement_mode,
            'extracted_text' => $this->extracted_text ?? '',
            'ocr_confidence' => $this->ocr_confidence,
            'word_count' => $this->word_count,
            'char_count' => $this->char_count,
        ];
    }

    public function croppedAbsolutePath(): string
    {
        return Storage::disk('public')->path($this->cropped_image_path);
    }
}
