import { type QuadCorners } from '@/lib/smart-crop';
import { LucideIcon } from 'lucide-react';

export interface Auth {
    user: User;
}

export interface BreadcrumbItem {
    title: string;
    href: string;
}

export interface NavGroup {
    title: string;
    items: NavItem[];
}

export interface NavItem {
    title: string;
    url: string;
    icon?: LucideIcon | null;
    isActive?: boolean;
}

export interface SharedData {
    name: string;
    quote: { message: string; author: string };
    auth: Auth;
    [key: string]: unknown;
}

export interface User {
    id: number;
    name: string;
    email: string;
    avatar?: string;
    email_verified_at: string | null;
    created_at: string;
    updated_at: string;
    [key: string]: unknown;
}

export interface DocumentScanPageItem {
    id: number;
    page_number: number;
    original_image_url: string;
    cropped_image_url: string;
    original_file_size: number | null;
    cropped_file_size: number | null;
    original_file_size_human: string | null;
    cropped_file_size_human: string | null;
    crop_corners: QuadCorners | null;
    enhancement_mode: 'original' | 'enhance' | 'bw';
    extracted_text: string;
    ocr_confidence: number | null;
    word_count: number;
    char_count: number;
}

export interface DocumentScanItem {
    id: number;
    title: string;
    folder: string | null;
    tags: string[];
    is_favorite: boolean;
    original_filename: string | null;
    original_image_url: string;
    cropped_image_url: string;
    original_file_size: number | null;
    cropped_file_size: number | null;
    original_file_size_human: string | null;
    cropped_file_size_human: string | null;
    page_count: number;
    pages: DocumentScanPageItem[];
    crop_corners: QuadCorners | null;
    enhancement_mode: 'original' | 'enhance' | 'bw';
    extracted_text: string;
    ocr_confidence: number | null;
    word_count: number;
    char_count: number;
    ocr_language: string;
    processing_ms: number | null;
    status: 'completed' | 'failed';
    is_shared: boolean;
    share_token: string | null;
    share_url: string | null;
    share_expires_at: string | null;
    share_expires_at_human: string | null;
    created_at: string | null;
    created_at_human: string | null;
}

export interface FolderSummary {
    name: string;
    count: number;
}

export interface DashboardStats {
    totalScans: number;
    totalWords: number;
    avgConfidence: number | null;
}

export interface OcrLanguageOption {
    code: string;
    label: string;
    native: string;
    available: boolean;
}

export interface OcrStatus {
    available: boolean;
    languages: string[];
    languageOptions: OcrLanguageOption[];
    defaultLanguage: string;
    khmerInstalled: boolean;
}
