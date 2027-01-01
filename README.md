# SmartDoc OCR

Automatic **Smart Document Crop** and **OCR Text Extraction** built with the official **Laravel + Inertia.js + React** starter kit (with built-in authentication).

## Features

- **Live Real-Time Camera Scanner & Multi-Cue Smart Crop**:
  - Open **Live Camera Scan** (`getUserMedia`, requires HTTPS on mobile browsers) to see the green 4-corner document boundary tracking your document in real time, with corner smoothing, flashlight/flip controls, and optional **Auto-Capture** once steady.
  - Multi-strategy edge detector handles uneven lighting, shadows, and varied desk surfaces by scoring candidate quadrilaterals against actual Sobel border edges and applying a **bilinear-interpolated 4-point projective perspective warp**.
  - Instant post-capture corner review (plus optional pre-OCR review for uploaded images) and enhancement filters: **Smart Enhance**, **Original Color**, or **High-Contrast B&W**.
  - Optional **Fine-Tune Crop** view lets you drag or keyboard-nudge any of the 4 corners and re-run OCR anytime.
- **Server-Side Tesseract OCR**:
  - Runs `tesseract` safely via Symfony `Process` (`App\Services\OcrService`) with TSV word-level confidence scoring and automatic document title suggestion.
  - Edit extracted text, copy to clipboard in one click, download `.txt` or cropped `.png`, and search across all scanned documents.
- **Built-In Laravel Starter Kit Auth**:
  - Full registration, login, password reset, profile & appearance settings, and per-user private document libraries protected by `DocumentScanPolicy`.
- **One-Click Sample Invoice**:
  - Includes a built-in **"Try Sample Invoice"** generator that creates a realistic tilted printed invoice on a dark desk so you can test auto-crop + perspective straightening + OCR immediately.

## Tech Stack

- **Backend**: Laravel 12, PHP 8.3+, SQLite, Tesseract OCR (`tesseract-ocr`)
- **Frontend**: Inertia.js v2, React 19, TypeScript, Tailwind CSS v4, Radix UI / Lucide Icons

## Local Setup

```bash
# 1. Install system OCR dependency (Ubuntu/Debian)
sudo apt-get update && sudo apt-get install -y tesseract-ocr tesseract-ocr-eng
# (macOS: brew install tesseract)

# 2. Install PHP & JS dependencies
composer install
npm install

# 3. Environment & database
cp .env.example .env
php artisan key:generate
touch database/database.sqlite
php artisan migrate
php artisan storage:link

# 4. Run dev servers
composer run dev
```

## Running Tests

```bash
php artisan test
npm run build
```
