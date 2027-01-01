import AppLogoIcon from '@/components/app-logo-icon';
import { Button } from '@/components/ui/button';
import { type SharedData } from '@/types';
import { Head, Link, usePage } from '@inertiajs/react';
import { ArrowRight, Camera, Crop, FileText, Lock, ScanLine, Sparkles } from 'lucide-react';

export default function Welcome() {
    const { auth } = usePage<SharedData>().props;

    return (
        <>
            <Head title="Automatic Document Crop & Text Extraction" />

            <div className="bg-background text-foreground flex min-h-screen flex-col overflow-x-clip">
                <header className="border-border/80 border-b">
                    <div className="mx-auto flex h-16 max-w-6xl items-center justify-between px-4 sm:px-6">
                        <Link href={route('home')} className="flex items-center gap-2.5 font-semibold tracking-tight">
                            <span className="bg-primary text-primary-foreground flex size-8 items-center justify-center rounded-md">
                                <AppLogoIcon className="size-5" />
                            </span>
                            <span>SmartDoc OCR</span>
                        </Link>

                        <nav aria-label="Primary" className="flex items-center gap-2.5">
                            {auth.user ? (
                                <Button asChild>
                                    <Link href={route('dashboard')}>
                                        Open Scanner
                                        <ArrowRight className="ml-1.5 size-4" aria-hidden="true" />
                                    </Link>
                                </Button>
                            ) : (
                                <>
                                    <Button variant="ghost" asChild>
                                        <Link href={route('login')}>Log in</Link>
                                    </Button>
                                    <Button asChild>
                                        <Link href={route('register')}>Create Account</Link>
                                    </Button>
                                </>
                            )}
                        </nav>
                    </div>
                </header>

                <main className="mx-auto flex w-full max-w-6xl flex-1 flex-col justify-center gap-16 px-4 py-14 sm:px-6 lg:py-20">
                    {/* Hero Section */}
                    <section className="grid items-center gap-12 lg:grid-cols-12">
                        <div className="lg:col-span-6">
                            <p className="text-primary text-xs font-semibold tracking-widest uppercase">
                                Laravel · Inertia · React · Tesseract OCR
                            </p>
                            <h1 className="mt-3 text-4xl font-semibold tracking-tight sm:text-5xl">
                                Snap any document. Auto-crop and extract text in seconds.
                            </h1>
                            <p className="text-muted-foreground mt-4 max-w-xl text-base leading-relaxed sm:text-lg">
                                SmartDoc OCR automatically detects document edges, straightens tilted perspectives so users never have to crop manually, enhances legibility, and reads every word with server-side OCR.
                            </p>

                            <div className="mt-8 flex flex-wrap items-center gap-3">
                                {auth.user ? (
                                    <Button size="lg" className="min-h-12 gap-2 px-6" asChild>
                                        <Link href={route('dashboard')}>
                                            <ScanLine className="size-4" aria-hidden="true" />
                                            Go to Document Scanner
                                        </Link>
                                    </Button>
                                ) : (
                                    <>
                                        <Button size="lg" className="min-h-12 gap-2 px-6" asChild>
                                            <Link href={route('register')}>
                                                Start Scanning Free
                                                <ArrowRight className="size-4" aria-hidden="true" />
                                            </Link>
                                        </Button>
                                        <Button size="lg" variant="outline" className="min-h-12 px-6" asChild>
                                            <Link href={route('login')}>Sign In</Link>
                                        </Button>
                                    </>
                                )}
                            </div>
                        </div>

                        {/* Tactile Visual Before -> After Scanner Preview */}
                        <div className="lg:col-span-6">
                            <div className="bg-card border-border rounded-2xl border p-5 shadow-sm sm:p-6">
                                <div className="grid gap-4 sm:grid-cols-2">
                                    {/* Left: Tilted Paper with Green Auto-Crop Reticle */}
                                    <div className="flex flex-col gap-2">
                                        <span className="text-muted-foreground text-xs font-medium">
                                            1. Auto Edge Detection
                                        </span>
                                        <div className="relative flex aspect-[4/5] items-center justify-center overflow-hidden rounded-xl bg-stone-900 p-5">
                                            <div
                                                aria-hidden="true"
                                                className="relative h-4/5 w-4/5 -rotate-6 rounded-xs bg-stone-50 p-4 text-stone-800 shadow-lg ring-2 ring-emerald-400"
                                            >
                                                <span className="absolute -top-1.5 -left-1.5 size-3 rounded-full border-2 border-white bg-emerald-500" />
                                                <span className="absolute -top-1.5 -right-1.5 size-3 rounded-full border-2 border-white bg-emerald-500" />
                                                <span className="absolute -right-1.5 -bottom-1.5 size-3 rounded-full border-2 border-white bg-emerald-500" />
                                                <span className="absolute -bottom-1.5 -left-1.5 size-3 rounded-full border-2 border-white bg-emerald-500" />

                                                <div className="h-2 w-2/3 rounded bg-stone-800" />
                                                <div className="mt-2 h-1.5 w-1/2 rounded bg-stone-400" />
                                                <div className="mt-4 space-y-2">
                                                    <div className="h-1.5 w-full rounded bg-stone-300" />
                                                    <div className="h-1.5 w-11/12 rounded bg-stone-300" />
                                                    <div className="h-1.5 w-4/5 rounded bg-stone-300" />
                                                    <div className="h-1.5 w-full rounded bg-stone-300" />
                                                </div>
                                                <div className="mt-5 flex justify-end">
                                                    <div className="h-2 w-1/3 rounded bg-emerald-700/80" />
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    {/* Right: Rectified & Extracted OCR Output */}
                                    <div className="flex flex-col gap-2">
                                        <span className="text-primary text-xs font-medium">
                                            2. Straightened + OCR Text
                                        </span>
                                        <div className="bg-muted/60 border-border flex aspect-[4/5] flex-col justify-between rounded-xl border p-4">
                                            <div className="space-y-2 font-mono text-xs leading-relaxed">
                                                <p className="text-foreground font-semibold">NORTHSTAR STUDIO LLC</p>
                                                <p className="text-muted-foreground">INVOICE #NS-2027-0418</p>
                                                <div className="border-border border-t pt-2">
                                                    <p>Document Scanner API — $450.00</p>
                                                    <p>OCR Pipeline Setup — $320.00</p>
                                                    <p>Cloud Storage — $125.00</p>
                                                </div>
                                                <p className="text-primary pt-1 font-semibold">TOTAL DUE: $1,075.00</p>
                                            </div>
                                            <div className="border-border text-muted-foreground flex items-center justify-between border-t pt-2.5 text-[11px]">
                                                <span>96.4% OCR confidence</span>
                                                <span className="text-primary font-medium">Ready to copy</span>
                                            </div>
                                        </div>
                                    </div>
                                </div>
                            </div>
                        </div>
                    </section>

                    {/* Core Capabilities */}
                    <section aria-labelledby="features-heading" className="grid gap-6 border-t pt-12 md:grid-cols-3">
                        <h2 id="features-heading" className="sr-only">
                            Key Features
                        </h2>
                        <article className="space-y-2">
                            <div className="bg-accent text-accent-foreground inline-flex size-10 items-center justify-center rounded-lg">
                                <Crop className="size-5" aria-hidden="true" />
                            </div>
                            <h3 className="text-base font-semibold">Zero-Touch Smart Crop</h3>
                            <p className="text-muted-foreground text-sm leading-relaxed">
                                Automatically locates document boundaries against desks or backgrounds and applies a 4-point perspective warp to flatten tilted pages.
                            </p>
                        </article>

                        <article className="space-y-2">
                            <div className="bg-accent text-accent-foreground inline-flex size-10 items-center justify-center rounded-lg">
                                <Sparkles className="size-5" aria-hidden="true" />
                            </div>
                            <h3 className="text-base font-semibold">Server-Side Tesseract OCR</h3>
                            <p className="text-muted-foreground text-sm leading-relaxed">
                                Extracts clean, editable text with word-level confidence metrics, instant clipboard copy, search across past scans, and one-click `.txt` export.
                            </p>
                        </article>

                        <article className="space-y-2">
                            <div className="bg-accent text-accent-foreground inline-flex size-10 items-center justify-center rounded-lg">
                                <Lock className="size-5" aria-hidden="true" />
                            </div>
                            <h3 className="text-base font-semibold">Built-In Laravel Auth &amp; Mobile Capture</h3>
                            <p className="text-muted-foreground text-sm leading-relaxed">
                                Powered by Laravel&apos;s official React + Inertia starter kit with private per-user scan libraries and native mobile camera capture.
                            </p>
                        </article>
                    </section>
                </main>

                <footer className="border-border/80 border-t py-6">
                    <div className="text-muted-foreground mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 text-xs sm:px-6">
                        <span className="inline-flex items-center gap-1.5">
                            <Camera className="size-3.5" aria-hidden="true" />
                            SmartDoc OCR — Built with Laravel, Inertia.js &amp; React
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <FileText className="size-3.5" aria-hidden="true" />
                            Auto Smart Crop + Tesseract OCR
                        </span>
                    </div>
                </footer>
            </div>
        </>
    );
}
