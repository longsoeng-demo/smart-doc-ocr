<?php

use App\Http\Controllers\DocumentScanController;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

Route::get('/', function () {
    return Inertia::render('welcome');
})->name('home');

Route::middleware(['auth'])->group(function () {
    Route::get('dashboard', [DocumentScanController::class, 'index'])->name('dashboard');
    Route::post('documents', [DocumentScanController::class, 'store'])->name('documents.store');
    Route::patch('documents/{documentScan}', [DocumentScanController::class, 'update'])->name('documents.update');
    Route::post('documents/{documentScan}/recrop', [DocumentScanController::class, 'recrop'])->name('documents.recrop');
    Route::post('documents/{documentScan}/ocr', [DocumentScanController::class, 'reOcr'])->name('documents.reocr');
    Route::delete('documents/{documentScan}', [DocumentScanController::class, 'destroy'])->name('documents.destroy');
    Route::get('documents/{documentScan}/download', [DocumentScanController::class, 'download'])->name('documents.download');
});

require __DIR__.'/settings.php';
require __DIR__.'/auth.php';
