import { type DetectedEntity, extractActionableEntities } from '@/lib/extract-entities';
import { Calendar, Check, Copy, DollarSign, ExternalLink, Globe, Mail, Phone, Sparkles } from 'lucide-react';
import { useMemo, useState } from 'react';

interface DetectedInfoBarProps {
    text: string;
}

function EntityIcon({ kind }: { kind: DetectedEntity['kind'] }) {
    switch (kind) {
        case 'phone':
            return <Phone className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />;
        case 'email':
            return <Mail className="size-3 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />;
        case 'url':
            return <Globe className="size-3 shrink-0 text-violet-600 dark:text-violet-400" aria-hidden="true" />;
        case 'amount':
            return <DollarSign className="size-3 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />;
        case 'date':
            return <Calendar className="size-3 shrink-0 text-rose-600 dark:text-rose-400" aria-hidden="true" />;
    }
}

export function DetectedInfoBar({ text }: DetectedInfoBarProps) {
    const entities = useMemo(() => extractActionableEntities(text), [text]);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    if (entities.length === 0) {
        return null;
    }

    const handleCopy = async (key: string, value: string) => {
        try {
            await navigator.clipboard.writeText(value);
            setCopiedKey(key);
            window.setTimeout(() => setCopiedKey(null), 1800);
        } catch {
            // Clipboard unavailable
        }
    };

    return (
        <div className="bg-muted/40 border-border min-w-0 space-y-2 rounded-lg border p-3">
            <div className="text-muted-foreground flex items-center gap-1.5 text-xs font-medium">
                <Sparkles className="text-primary size-3.5 shrink-0" aria-hidden="true" />
                <span>Quick Detected Info ({entities.length})</span>
            </div>
            <div className="flex flex-wrap gap-1.5">
                {entities.map((entity) => {
                    const key = `${entity.kind}:${entity.value}`;
                    const isCopied = copiedKey === key;

                    return (
                        <div
                            key={key}
                            className="bg-background border-border inline-flex max-w-full items-center gap-1.5 rounded-full border py-1 pr-1.5 pl-2.5 text-xs shadow-2xs"
                        >
                            <EntityIcon kind={entity.kind} />
                            {entity.href ? (
                                <a
                                    href={entity.href}
                                    target={entity.kind === 'url' ? '_blank' : undefined}
                                    rel={entity.kind === 'url' ? 'noopener noreferrer' : undefined}
                                    className="text-foreground max-w-[200px] truncate font-medium hover:underline"
                                >
                                    {entity.value}
                                </a>
                            ) : (
                                <span className="text-foreground max-w-[200px] truncate font-medium">
                                    {entity.value}
                                </span>
                            )}
                            {entity.href && entity.kind === 'url' && (
                                <a
                                    href={entity.href}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    aria-label={`Open ${entity.value}`}
                                    className="text-muted-foreground hover:text-foreground rounded-full p-0.5"
                                >
                                    <ExternalLink className="size-3" aria-hidden="true" />
                                </a>
                            )}
                            <button
                                type="button"
                                onClick={() => void handleCopy(key, entity.value)}
                                aria-label={`Copy ${entity.value}`}
                                className="text-muted-foreground hover:text-foreground rounded-full p-0.5"
                            >
                                {isCopied ? (
                                    <Check className="size-3 text-emerald-600" aria-hidden="true" />
                                ) : (
                                    <Copy className="size-3" aria-hidden="true" />
                                )}
                            </button>
                        </div>
                    );
                })}
            </div>
        </div>
    );
}
