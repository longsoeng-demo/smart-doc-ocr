export type DetectedEntityKind = 'phone' | 'email' | 'url' | 'amount' | 'date';

export interface DetectedEntity {
    kind: DetectedEntityKind;
    value: string;
    /** Actionable href (tel:, mailto:, https://) if applicable */
    href?: string;
}

const KHMER_DIGITS: Record<string, string> = {
    '០': '0',
    '១': '1',
    '២': '2',
    '៣': '3',
    '៤': '4',
    '៥': '5',
    '៦': '6',
    '៧': '7',
    '៨': '8',
    '៩': '9',
};

function toLatinDigits(input: string): string {
    return input.replace(/[០-៩]/g, (ch) => KHMER_DIGITS[ch] ?? ch);
}

/**
 * Extract actionable structured information (emails, URLs, phone numbers including
 * Cambodian +855 / 0xx formats, USD & KHR currency totals, and dates) from OCR text.
 */
export function extractActionableEntities(text: string): DetectedEntity[] {
    if (!text || !text.trim()) {
        return [];
    }

    const results: DetectedEntity[] = [];
    const seen = new Set<string>();

    const pushUnique = (entity: DetectedEntity) => {
        const key = `${entity.kind}:${entity.value.toLowerCase().replace(/\s+/g, ' ').trim()}`;
        if (seen.has(key)) return;
        seen.add(key);
        results.push(entity);
    };

    // 1. Emails
    const emailRegex = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;
    for (const match of text.matchAll(emailRegex)) {
        const value = match[0];
        pushUnique({ kind: 'email', value, href: `mailto:${value}` });
    }

    // 2. URLs (http/https or www.)
    const urlRegex = /\b(?:https?:\/\/|www\.)[^\s<>"')\]}]+/gi;
    for (const match of text.matchAll(urlRegex)) {
        const raw = match[0].replace(/[.,;:!?]+$/, '');
        if (raw.length < 6) continue;
        const href = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        pushUnique({ kind: 'url', value: raw, href });
    }

    // 3. Phone numbers (Cambodia +855 / 0xx xxx xxx(x) & general international numbers)
    const normalizedForPhones = toLatinDigits(text);
    const phoneRegex = /(?<!\d)(?:\+855[\s.-]?\d{1,2}[\s.-]?\d{3}[\s.-]?\d{3,4}|0\d{1,2}[\s.-]?\d{3}[\s.-]?\d{3,4}|\+\d{1,3}[\s.-]?\(?\d{2,4}\)?[\s.-]?\d{3,4}[\s.-]?\d{3,4})(?!\d)/g;
    for (const match of normalizedForPhones.matchAll(phoneRegex)) {
        const value = match[0].trim();
        const digitsOnly = value.replace(/[^\d+]/g, '');
        if (digitsOnly.replace(/\+/g, '').length < 8 || digitsOnly.replace(/\+/g, '').length > 15) {
            continue;
        }
        pushUnique({ kind: 'phone', value, href: `tel:${digitsOnly}` });
    }

    // 4. Currency amounts (USD $, USD xxx, KHR / Riel ៛, including Khmer digits)
    const amountRegex =
        /(?:\$\s?[0-9០-៩]{1,3}(?:,[0-9០-៩]{3})*(?:\.[0-9០-៩]{1,2})?|\$\s?[0-9០-៩]+(?:\.[0-9០-៩]{1,2})?|(?:USD|US\$|KHR|RIEL)\s?[0-9០-៩,]+(?:\.[0-9០-៩]{1,2})?|[0-9០-៩]{1,3}(?:,[0-9០-៩]{3})+(?:\.[0-9០-៩]{1,2})?\s?(?:USD|KHR|៛|រៀល)|[0-9០-៩]+(?:\.[0-9០-៩]{1,2})?\s?(?:៛|រៀល|KHR|USD))/gi;
    for (const match of text.matchAll(amountRegex)) {
        const value = match[0].trim();
        if (value.length >= 2) {
            pushUnique({ kind: 'amount', value });
        }
    }

    // 5. Dates (YYYY-MM-DD, DD/MM/YYYY, Month DD, YYYY)
    const dateRegex =
        /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{2,4}|(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2},?\s+\d{4})\b/gi;
    for (const match of normalizedForPhones.matchAll(dateRegex)) {
        const value = match[0].trim();
        pushUnique({ kind: 'date', value });
    }

    return results.slice(0, 16);
}
