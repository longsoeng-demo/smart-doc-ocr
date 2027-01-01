import { Button } from '@/components/ui/button';
import { Smartphone } from 'lucide-react';
import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
    prompt: () => Promise<void>;
    userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export function PwaInstallButton() {
    const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
    const [installed, setInstalled] = useState(false);

    useEffect(() => {
        if (window.matchMedia?.('(display-mode: standalone)').matches) {
            setInstalled(true);
            return;
        }

        const handleBeforeInstall = (e: Event) => {
            e.preventDefault();
            setDeferredPrompt(e as BeforeInstallPromptEvent);
        };

        const handleInstalled = () => {
            setInstalled(true);
            setDeferredPrompt(null);
        };

        window.addEventListener('beforeinstallprompt', handleBeforeInstall);
        window.addEventListener('appinstalled', handleInstalled);

        return () => {
            window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
            window.removeEventListener('appinstalled', handleInstalled);
        };
    }, []);

    if (installed || !deferredPrompt) {
        return null;
    }

    const handleInstall = async () => {
        await deferredPrompt.prompt();
        const choice = await deferredPrompt.userChoice;
        if (choice.outcome === 'accepted') {
            setInstalled(true);
        }
        setDeferredPrompt(null);
    };

    return (
        <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => void handleInstall()}
            className="min-h-9 gap-1.5"
        >
            <Smartphone className="size-3.5 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
            Install App
        </Button>
    );
}
