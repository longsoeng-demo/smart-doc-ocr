<?php

namespace App\Services;

use Illuminate\Support\Facades\Log;
use Symfony\Component\Process\Process;

class OcrService
{
    /**
     * Check whether the system Tesseract OCR binary is installed and executable.
     */
    public function isAvailable(): bool
    {
        try {
            $process = new Process([$this->binary(), '--version']);
            $process->setTimeout(5);
            $process->run();

            return $process->isSuccessful();
        } catch (\Throwable) {
            return false;
        }
    }

    /**
     * Return installed single Tesseract language codes (e.g. ['eng', 'khm']).
     *
     * @return list<string>
     */
    public function availableLanguages(): array
    {
        try {
            $process = new Process([$this->binary(), '--list-langs']);
            $process->setTimeout(5);
            $process->run();

            if (! $process->isSuccessful()) {
                return ['eng'];
            }

            $lines = preg_split('/\r\n|\r|\n/', trim($process->getOutput()));
            $langs = [];

            foreach ($lines as $index => $line) {
                if ($index === 0 && str_contains(strtolower($line), 'list of available')) {
                    continue;
                }
                $code = trim($line);
                if ($code !== '' && $code !== 'osd' && preg_match('/^[a-zA-Z0-9_-]+$/', $code)) {
                    $langs[] = $code;
                }
            }

            return $langs !== [] ? array_values(array_unique($langs)) : ['eng'];
        } catch (\Throwable) {
            return ['eng'];
        }
    }

    /**
     * Whether the Khmer Tesseract language pack (khm) is installed.
     */
    public function hasKhmer(): bool
    {
        return in_array('khm', $this->availableLanguages(), true);
    }

    /**
     * Default OCR language: prefers Khmer + English when both packs are installed.
     */
    public function defaultLanguage(): string
    {
        $installed = $this->availableLanguages();
        $hasKhm = in_array('khm', $installed, true);
        $hasEng = in_array('eng', $installed, true);

        if ($hasKhm && $hasEng) {
            return 'khm+eng';
        }

        if ($hasKhm) {
            return 'khm';
        }

        return $installed[0] ?? 'eng';
    }

    /**
     * Return user-facing OCR language presets tailored for Khmer, English, and bilingual documents.
     *
     * @return list<array{code: string, label: string, native: string, available: bool}>
     */
    public function languageOptions(): array
    {
        $installed = $this->availableLanguages();
        $hasKhm = in_array('khm', $installed, true);
        $hasEng = in_array('eng', $installed, true);

        return [
            [
                'code' => 'khm+eng',
                'label' => 'Khmer + English',
                'native' => 'ខ្មែរ + EN',
                'available' => $hasKhm && $hasEng,
            ],
            [
                'code' => 'khm',
                'label' => 'Khmer',
                'native' => 'ខ្មែរ',
                'available' => $hasKhm,
            ],
            [
                'code' => 'eng',
                'label' => 'English',
                'native' => 'EN',
                'available' => $hasEng,
            ],
        ];
    }

    /**
     * Validate and resolve a single or combined ('khm+eng') language string against installed packs.
     */
    public function resolveLanguage(?string $requested): string
    {
        $installed = $this->availableLanguages();
        $raw = trim((string) $requested);

        if ($raw === '') {
            return $this->defaultLanguage();
        }

        $parts = array_filter(
            array_map('trim', explode('+', $raw)),
            fn (string $code) => $code !== '' && in_array($code, $installed, true),
        );

        $unique = array_values(array_unique($parts));

        if ($unique !== []) {
            return implode('+', $unique);
        }

        return $this->defaultLanguage();
    }

    /**
     * Extract text and average word confidence from an image using Tesseract OCR.
     *
     * @return array{text: string, confidence: float|null, word_count: int, char_count: int, language: string, processing_ms: int, status: string, error: string|null}
     */
    public function extractText(string $imagePath, ?string $language = null): array
    {
        $start = microtime(true);
        $safeLang = $this->resolveLanguage($language);

        if (! is_file($imagePath)) {
            return $this->failureResult($start, $safeLang, 'Image file not found for OCR processing.');
        }

        try {
            // 1. Plain text extraction with automatic page segmentation (PSM 3)
            $textProcess = new Process([
                $this->binary(),
                $imagePath,
                'stdout',
                '-l',
                $safeLang,
                '--oem',
                '3',
                '--psm',
                '3',
            ]);
            $textProcess->setTimeout(45);
            $textProcess->run();

            if (! $textProcess->isSuccessful()) {
                $err = trim($textProcess->getErrorOutput()) ?: 'Tesseract failed to process the document.';
                Log::warning('OCR extraction failed', ['error' => $err, 'language' => $safeLang]);

                return $this->failureResult($start, $safeLang, $err);
            }

            $rawText = trim($this->normalizeText($textProcess->getOutput()));

            // 2. TSV extraction to calculate genuine average word confidence
            $confidence = $this->measureConfidence($imagePath, $safeLang);

            $wordCount = $rawText === '' ? 0 : count(preg_split('/\s+/u', $rawText, -1, PREG_SPLIT_NO_EMPTY));
            $charCount = mb_strlen($rawText);
            $elapsedMs = (int) round((microtime(true) - $start) * 1000);

            return [
                'text' => $rawText,
                'confidence' => $confidence,
                'word_count' => $wordCount,
                'char_count' => $charCount,
                'language' => $safeLang,
                'processing_ms' => $elapsedMs,
                'status' => 'completed',
                'error' => null,
            ];
        } catch (\Throwable $e) {
            Log::error('OCR exception', ['message' => $e->getMessage()]);

            return $this->failureResult($start, $safeLang, 'OCR engine is unavailable on this server.');
        }
    }

    /**
     * Derive a concise, human-friendly document title from OCR output or filename.
     */
    public function suggestTitle(string $extractedText, ?string $originalFilename = null): string
    {
        foreach (preg_split('/\r\n|\r|\n/', $extractedText) as $line) {
            $clean = trim(preg_replace('/\s+/u', ' ', $line) ?? '');
            if (mb_strlen($clean) >= 3) {
                return mb_strlen($clean) > 64 ? mb_substr($clean, 0, 61).'...' : $clean;
            }
        }

        if ($originalFilename) {
            $name = pathinfo($originalFilename, PATHINFO_FILENAME);
            $clean = trim(str_replace(['_', '-'], ' ', $name));
            if ($clean !== '') {
                return mb_substr(ucfirst($clean), 0, 64);
            }
        }

        return 'Scanned Document '.now()->format('M j, H:i');
    }

    private function measureConfidence(string $imagePath, string $safeLang): ?float
    {
        $tsvProcess = new Process([
            $this->binary(),
            $imagePath,
            'stdout',
            '-l',
            $safeLang,
            '--oem',
            '3',
            '--psm',
            '3',
            'tsv',
        ]);
        $tsvProcess->setTimeout(35);
        $tsvProcess->run();

        if (! $tsvProcess->isSuccessful()) {
            return null;
        }

        $lines = preg_split('/\r\n|\r|\n/', trim($tsvProcess->getOutput()));
        $scores = [];

        foreach ($lines as $index => $line) {
            if ($index === 0) {
                continue;
            }
            $cols = explode("\t", $line);
            if (count($cols) >= 12) {
                $conf = (float) $cols[10];
                $word = trim($cols[11]);
                if ($word !== '' && $conf >= 0) {
                    $scores[] = $conf;
                }
            }
        }

        if ($scores === []) {
            return null;
        }

        return round(array_sum($scores) / count($scores), 1);
    }

    private function normalizeText(string $text): string
    {
        $clean = str_replace("\f", "\n", $text);
        $clean = preg_replace("/\r\n|\r/", "\n", $clean) ?? $clean;
        $clean = preg_replace("/\n{3,}/", "\n\n", $clean) ?? $clean;

        return $clean;
    }

    private function binary(): string
    {
        $configured = trim((string) config('services.tesseract.binary', 'tesseract'));

        if ($configured !== '' && $configured !== 'tesseract') {
            return $configured;
        }

        foreach (['/usr/bin/tesseract', '/usr/local/bin/tesseract', '/opt/homebrew/bin/tesseract'] as $candidate) {
            if (@is_executable($candidate)) {
                return $candidate;
            }
        }

        return 'tesseract';
    }

    /**
     * @return array{text: string, confidence: float|null, word_count: int, char_count: int, language: string, processing_ms: int, status: string, error: string|null}
     */
    private function failureResult(float $start, string $language, string $error): array
    {
        return [
            'text' => '',
            'confidence' => null,
            'word_count' => 0,
            'char_count' => 0,
            'language' => $language,
            'processing_ms' => (int) round((microtime(true) - $start) * 1000),
            'status' => 'failed',
            'error' => $error,
        ];
    }
}
