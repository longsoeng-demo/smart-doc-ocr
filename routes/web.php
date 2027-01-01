<?php

use App\Http\Controllers\DocumentScanController;
use App\Http\Controllers\SharedDocumentController;
use Illuminate\Support\Facades\Route;
use Inertia\Inertia;

Route::get('/', function () {
    return Inertia::render('welcome');
})->name('home');

// Public temporary share link routes
Route::get('s/{token}', [SharedDocumentController::class, 'show'])->name('shared.show');
Route::get('s/{token}/pdf', [SharedDocumentController::class, 'downloadPdf'])->name('shared.pdf');
Route::get('s/{token}/txt', [SharedDocumentController::class, 'downloadTxt'])->name('shared.txt');

Route::middleware(['auth'])->group(function () {
    Route::get('dashboard', [DocumentScanController::class, 'index'])->name('dashboard');
    Route::post('documents', [DocumentScanController::class, 'store'])->name('documents.store');
    Route::post('documents/export-pdf', [DocumentScanController::class, 'exportCombinedPdf'])->name('documents.export-pdf');
    Route::patch('documents/{documentScan}', [DocumentScanController::class, 'update'])->name('documents.update');
    Route::post('documents/{documentScan}/favorite', [DocumentScanController::class, 'toggleFavorite'])->name('documents.favorite');
    Route::post('documents/{documentScan}/recrop', [DocumentScanController::class, 'recrop'])->name('documents.recrop');
    Route::post('documents/{documentScan}/ocr', [DocumentScanController::class, 'reOcr'])->name('documents.reocr');
    Route::post('documents/{documentScan}/pages', [DocumentScanController::class, 'addPage'])->name('documents.pages.store');
    Route::patch('documents/{documentScan}/pages/reorder', [DocumentScanController::class, 'reorderPages'])->name('documents.pages.reorder');
    Route::delete('documents/{documentScan}/pages/{page}', [DocumentScanController::class, 'deletePage'])->name('documents.pages.destroy');
    Route::post('documents/{documentScan}/share', [DocumentScanController::class, 'createShare'])->name('documents.share.create');
    Route::delete('documents/{documentScan}/share', [DocumentScanController::class, 'revokeShare'])->name('documents.share.revoke');
    Route::delete('documents/{documentScan}', [DocumentScanController::class, 'destroy'])->name('documents.destroy');
    Route::get('documents/{documentScan}/download', [DocumentScanController::class, 'download'])->name('documents.download');
    Route::get('documents/{documentScan}/pdf', [DocumentScanController::class, 'downloadPdf'])->name('documents.pdf');
});

require __DIR__.'/settings.php';
require __DIR__.'/auth.php';
