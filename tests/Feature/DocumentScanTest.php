<?php

namespace Tests\Feature;

use App\Models\DocumentScan;
use App\Models\User;
use Illuminate\Foundation\Testing\RefreshDatabase;
use Illuminate\Http\UploadedFile;
use Illuminate\Support\Facades\Storage;
use Tests\TestCase;

class DocumentScanTest extends TestCase
{
    use RefreshDatabase;

    private function makeTextDocumentImage(string $filename, string $line1, string $line2 = ''): UploadedFile
    {
        $img = imagecreatetruecolor(900, 320);
        $white = imagecolorallocate($img, 255, 255, 255);
        $black = imagecolorallocate($img, 15, 15, 15);
        imagefilledrectangle($img, 0, 0, 900, 320, $white);

        // Draw clear high-contrast text using built-in font scaled up via resampling for crisp OCR
        $small = imagecreatetruecolor(300, 100);
        $sw = imagecolorallocate($small, 255, 255, 255);
        $sb = imagecolorallocate($small, 10, 10, 10);
        imagefilledrectangle($small, 0, 0, 300, 100, $sw);
        imagestring($small, 5, 16, 20, $line1, $sb);
        if ($line2 !== '') {
            imagestring($small, 5, 16, 54, $line2, $sb);
        }

        imagecopyresampled($img, $small, 0, 0, 0, 0, 900, 320, 300, 100);
        imagedestroy($small);

        $tmpPath = sys_get_temp_dir().'/'.uniqid('ocr_test_', true).'.png';
        imagepng($img, $tmpPath);
        imagedestroy($img);

        return new UploadedFile($tmpPath, $filename, 'image/png', null, true);
    }

    public function test_dashboard_requires_authentication(): void
    {
        $this->get('/dashboard')->assertRedirect('/login');
    }

    public function test_user_can_upload_smart_cropped_document_and_extract_ocr_text(): void
    {
        Storage::fake('public');
        $user = User::factory()->create();

        $original = $this->makeTextDocumentImage('desk-photo.png', 'INVOICE 2027', 'TOTAL 1075');
        $cropped = $this->makeTextDocumentImage('cropped-doc.png', 'INVOICE 2027', 'TOTAL 1075');

        $corners = json_encode([
            ['x' => 0.1, 'y' => 0.1],
            ['x' => 0.9, 'y' => 0.1],
            ['x' => 0.9, 'y' => 0.9],
            ['x' => 0.1, 'y' => 0.9],
        ]);

        $response = $this->actingAs($user)->post(route('documents.store'), [
            'original_image' => $original,
            'cropped_image' => $cropped,
            'crop_corners' => $corners,
            'enhancement_mode' => 'enhance',
            'ocr_language' => 'eng',
        ]);

        $response->assertRedirect(route('dashboard'));

        $scan = DocumentScan::first();
        $this->assertNotNull($scan);
        $this->assertSame($user->id, $scan->user_id);
        $this->assertSame('completed', $scan->status);
        $this->assertNotEmpty($scan->extracted_text);
        $this->assertStringContainsStringIgnoringCase('INVOICE', $scan->extracted_text);
        $this->assertGreaterThan(0, $scan->word_count);
        Storage::disk('public')->assertExists($scan->original_image_path);
        Storage::disk('public')->assertExists($scan->cropped_image_path);

        $frontend = $scan->toFrontendArray();
        $this->assertSame(Storage::disk('public')->size($scan->original_image_path), $frontend['original_file_size']);
        $this->assertSame(Storage::disk('public')->size($scan->cropped_image_path), $frontend['cropped_file_size']);
        $this->assertGreaterThan(0, $frontend['original_file_size']);
        $this->assertGreaterThan(0, $frontend['cropped_file_size']);
        $this->assertMatchesRegularExpression('/^\d+(\.\d+)?\s(B|KB|MB)$/', (string) $frontend['original_file_size_human']);
        $this->assertMatchesRegularExpression('/^\d+(\.\d+)?\s(B|KB|MB)$/', (string) $frontend['cropped_file_size_human']);
    }

    public function test_user_can_update_download_recrop_and_delete_their_document_scan(): void
    {
        Storage::fake('public');
        $user = User::factory()->create();

        $originalPath = 'documents/'.$user->id.'/orig.png';
        $croppedPath = 'documents/'.$user->id.'/crop.png';
        Storage::disk('public')->put($originalPath, 'original-bytes');
        Storage::disk('public')->put($croppedPath, 'cropped-bytes');

        $scan = DocumentScan::create([
            'user_id' => $user->id,
            'title' => 'Initial Invoice',
            'original_filename' => 'invoice.png',
            'original_image_path' => $originalPath,
            'cropped_image_path' => $croppedPath,
            'enhancement_mode' => 'enhance',
            'extracted_text' => 'Old text',
            'word_count' => 2,
            'char_count' => 8,
            'ocr_language' => 'eng',
            'status' => 'completed',
        ]);

        // Update title and OCR text
        $this->actingAs($user)
            ->patch(route('documents.update', $scan), [
                'title' => 'Updated Receipt',
                'extracted_text' => 'Northstar Studio Receipt Paid',
            ])
            ->assertRedirect(route('dashboard'));

        $scan->refresh();
        $this->assertSame('Updated Receipt', $scan->title);
        $this->assertSame(4, $scan->word_count);

        // Download extracted text
        $downloadResponse = $this->actingAs($user)->get(route('documents.download', $scan));
        $downloadResponse->assertOk();
        $downloadResponse->assertHeader('Content-Type', 'text/plain; charset=UTF-8');
        $this->assertSame('Northstar Studio Receipt Paid', $downloadResponse->getContent());

        // Recrop & re-run OCR
        $newCropped = $this->makeTextDocumentImage('recropped.png', 'RECEIPT PAID');
        $this->actingAs($user)
            ->post(route('documents.recrop', $scan), [
                'cropped_image' => $newCropped,
                'enhancement_mode' => 'bw',
            ])
            ->assertRedirect(route('dashboard'));

        $scan->refresh();
        $this->assertSame('bw', $scan->enhancement_mode);
        $this->assertNotSame($croppedPath, $scan->cropped_image_path);
        Storage::disk('public')->assertMissing($croppedPath);
        Storage::disk('public')->assertExists($scan->cropped_image_path);

        // Delete removes DB record and stored images
        $currentCropped = $scan->cropped_image_path;
        $this->actingAs($user)
            ->delete(route('documents.destroy', $scan))
            ->assertRedirect(route('dashboard'));

        $this->assertDatabaseMissing('document_scans', ['id' => $scan->id]);
        Storage::disk('public')->assertMissing($originalPath);
        Storage::disk('public')->assertMissing($currentCropped);
    }

    public function test_other_users_cannot_access_or_modify_another_users_scan(): void
    {
        $owner = User::factory()->create();
        $otherUser = User::factory()->create();

        $scan = DocumentScan::create([
            'user_id' => $owner->id,
            'title' => 'Private Contract',
            'original_image_path' => 'documents/1/a.png',
            'cropped_image_path' => 'documents/1/b.png',
            'extracted_text' => 'Confidential',
            'word_count' => 1,
            'char_count' => 12,
        ]);

        $this->actingAs($otherUser)->get(route('documents.download', $scan))->assertForbidden();
        $this->actingAs($otherUser)->patch(route('documents.update', $scan), [
            'title' => 'Hacked',
            'extracted_text' => 'Nope',
        ])->assertForbidden();
        $this->actingAs($otherUser)->delete(route('documents.destroy', $scan))->assertForbidden();
    }

    public function test_user_can_rerun_ocr_with_khmer_and_english_language(): void
    {
        Storage::fake('public');
        $user = User::factory()->create();

        $original = $this->makeTextDocumentImage('bilingual-orig.png', 'INVOICE 2027', 'PHNOM PENH');
        $cropped = $this->makeTextDocumentImage('bilingual-crop.png', 'INVOICE 2027', 'PHNOM PENH');

        $this->actingAs($user)
            ->post(route('documents.store'), [
                'original_image' => $original,
                'cropped_image' => $cropped,
                'ocr_language' => 'eng',
            ])
            ->assertRedirect(route('dashboard'));

        $scan = DocumentScan::firstOrFail();
        $this->assertSame('eng', $scan->ocr_language);

        $this->actingAs($user)
            ->post(route('documents.reocr', $scan), [
                'ocr_language' => 'khm+eng',
            ])
            ->assertRedirect(route('dashboard'));

        $scan->refresh();
        $this->assertSame('khm+eng', $scan->ocr_language);
        $this->assertSame('completed', $scan->status);
        $this->assertStringContainsStringIgnoringCase('INVOICE', $scan->extracted_text);
    }
}
