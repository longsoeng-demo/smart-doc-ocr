<?php

use App\Models\User;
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
        Schema::create('document_scans', function (Blueprint $table) {
            $table->id();
            $table->foreignIdFor(User::class)->constrained()->cascadeOnDelete();
            $table->string('title');
            $table->string('original_filename')->nullable();
            $table->string('original_image_path');
            $table->string('cropped_image_path');
            $table->json('crop_corners')->nullable();
            $table->string('enhancement_mode', 32)->default('enhance');
            $table->longText('extracted_text')->nullable();
            $table->float('ocr_confidence')->nullable();
            $table->unsignedInteger('word_count')->default(0);
            $table->unsignedInteger('char_count')->default(0);
            $table->string('ocr_language', 16)->default('eng');
            $table->unsignedInteger('processing_ms')->nullable();
            $table->string('status', 32)->default('completed');
            $table->timestamps();

            $table->index(['user_id', 'created_at']);
        });
    }

    /**
     * Reverse the migrations.
     */
    public function down(): void
    {
        Schema::dropIfExists('document_scans');
    }
};
