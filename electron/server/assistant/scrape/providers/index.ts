import type { ScrapeProvider } from '../types';
import { javdbHttpProvider, JAVDB_PROVIDER_ID } from './javdb';

const REGISTRY = new Map<string, ScrapeProvider>([
    [JAVDB_PROVIDER_ID, javdbHttpProvider],
]);

export function registerScrapeProvider(provider: ScrapeProvider): void {
    REGISTRY.set(provider.id, provider);
}

export function getScrapeProvider(id: string): ScrapeProvider | undefined {
    return REGISTRY.get(id);
}

export function listScrapeProviders(): ScrapeProvider[] {
    return [...REGISTRY.values()];
}

export function resolveScrapeProviders(ids?: readonly string[]): ScrapeProvider[] {
    if (!ids?.length) return [javdbHttpProvider];
    const resolved: ScrapeProvider[] = [];
    const seen = new Set<string>();
    for (const rawId of ids) {
        const id = rawId.trim();
        if (!id || seen.has(id)) continue;
        const p = REGISTRY.get(id);
        if (p) {
            seen.add(id);
            resolved.push(p);
        }
    }
    return resolved.length ? resolved : [javdbHttpProvider];
}
