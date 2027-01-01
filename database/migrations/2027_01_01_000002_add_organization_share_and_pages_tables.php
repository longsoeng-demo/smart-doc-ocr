<?php

use App\Models\DocumentScan;
use Illuminate\Database\Migrations\Migration;
use Illuminate\Database\Schema\Blueprint;
use Illuminate\Support\Facades\Schema;

return new class extends Migration
{
    /**
     * Run the migrations.
     */
    public function up(): void
    {
        Schema::table('document_scans', function (Blueprint $table) {
            $table->string('folder', 60)->nullable()->after('title');
            $table->json('tags')->nullable()->after('folder');
            $table->boolean('is_favorite')->default(false)->after('tags');
            $table->string('share_token', 64)->nullable()->unique()->after('status');
            $table->timestamp('share_expires_at')->nullable()->after('share_token');

            $table->index(['user_id', 'folder']);
            $table->index(['user_id', 'is_favorite']);
        });

        Schema::create('document_scan_pages', function (Blueprint $table) {
            $table->id();
            $table->foreignIdFor(DocumentScan::class)->constrained()->cascadeOnDelete();
            $table->unsignedInteger('page_number')->default(1);
            $table->string('original_image_path');
            $table->string('cropped_image_path');
            $table->json('crop_corners')->nullable();
            $table->string('enhancement_mode', 32)->default('enhance');
            $table->longText('extracted_text')->nullable();
            $table->float('ocr_confidence')->nullable();
            $table->unsignedInteger('word_count')->default(0);
            $table->unsignedInteger('char_count')->default(0);
            $table->timestamps();

            $table->index(['document_scan_id', 'page_number']);
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('document_scan_pages');

        Schema::table('document_scans', function (Blueprint $table) {
            $table->dropIndex(['user_id', 'folder']);
            $table->dropIndex(['user_id', 'is_favorite']);
            $table->dropUnique(['share_token']);
            $table->dropColumn([
                'folder',
                'tags',
                'is_favorite',
                'share_token',
                'share_expires_at',
            ]);
        });
    }
};
