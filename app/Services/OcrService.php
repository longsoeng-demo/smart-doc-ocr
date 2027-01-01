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
     * Return installed Tesseract language codes.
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
                if ($code !== '' && $code !== 'osd' && preg_match('/^[a-zA-Z0-9_+-]+$/', $code)) {
                    $langs[] = $code;
                }
            }

            return $langs !== [] ? $langs : ['eng'];
        } catch (\Throwable) {
            return ['eng'];
        }
    }

    /**
     * Extract text and average word confidence from an image using Tesseract OCR.
     *
     * @return array{text: string, confidence: float|null, word_count: int, char_count: int, processing_ms: int, status: string, error: string|null}
     */
    public function extractText(string $imagePath, string $language = 'eng'): array
    {
        $start = microtime(true);

        if (! is_file($imagePath)) {
            return $this->failureResult($start, 'Image file not found for OCR processing.');
        }

        $safeLang = in_array($language, $this->availableLanguages(), true) ? $language : 'eng';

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
            $textProcess->setTimeout(30);
            $textProcess->run();

            if (! $textProcess->isSuccessful()) {
                $err = trim($textProcess->getErrorOutput()) ?: 'Tesseract failed to process the document.';
                Log::warning('OCR extraction failed', ['error' => $err]);

                return $this->failureResult($start, $err);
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
                'processing_ms' => $elapsedMs,
                'status' => 'completed',
                'error' => null,
            ];
        } catch (\Throwable $e) {
            Log::error('OCR exception', ['message' => $e->getMessage()]);

            return $this->failureResult($start, 'OCR engine is unavailable on this server.');
        }
    }

    /**
     * Derive a concise, human-friendly document title from OCR output or filename.
     */
    public function suggestTitle(string $extractedText, ?string $originalFilename = null): string
    {
        foreach (preg_split('/\r\n|\r|\n/', $extractedText) as $line) {
            $clean = trim(preg_replace('/\s+/', ' ', $line) ?? '');
            if (mb_strlen($clean) >= 4) {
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
        $tsvProcess->setTimeout(25);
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
            // TSV columns: level, page_num, block_num, par_num, line_num, word_num, left, top, width, height, conf, text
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
        // Strip form feed characters and collapse excessive blank lines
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
     * @return array{text: string, confidence: float|null, word_count: int, char_count: int, processing_ms: int, status: string, error: string|null}
     */
    private function failureResult(float $start, string $error): array
    {
        return [
            'text' => '',
            'confidence' => null,
            'word_count' => 0,
            'char_count' => 0,
            'processing_ms' => (int) round((microtime(true) - $start) * 1000),
            'status' => 'failed',
            'error' => $error,
        ];
    }
}
