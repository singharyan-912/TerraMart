import { isFunctionUnavailableError } from './adminHelpers.js';

const endpointStatusCache = new Map();
const CACHE_TTL_MS = 60_000;

export function clearCallableAvailabilityCache() {
    endpointStatusCache.clear();
}

export function resolveCallableEndpointUrl(functionsInstance, fnName) {
    if (!functionsInstance || !fnName) return null;
    if (typeof functionsInstance._url === 'function') {
        try {
            return functionsInstance._url(fnName);
        } catch {
            // fall through to manual URL resolution
        }
    }
    const emulatorOrigin = functionsInstance.emulatorOrigin;
    const projectId = functionsInstance.app?.options?.projectId;
    const region = functionsInstance.region || 'us-central1';
    if (!projectId) return null;
    if (emulatorOrigin) {
        return `${String(emulatorOrigin).replace(/\/$/, '')}/${projectId}/${region}/${fnName}`;
    }
    return `https://${region}-${projectId}.cloudfunctions.net/${fnName}`;
}

/**
 * Safely distinguish an undeployed / 404 callable endpoint (which browsers
 * convert into `functions/internal` when OPTIONS/POST lacks CORS headers)
 * from genuine backend HTTP 500 errors, permission errors, or offline state.
 */
export async function isCallableEndpointUnavailable(err, functionsInstance, fnName, fetchImpl = globalThis.fetch) {
    if (isFunctionUnavailableError(err)) {
        return true;
    }

    const code = String(err?.code || '').toLowerCase();
    if (code !== 'functions/internal' && code !== 'functions/unavailable') {
        return false;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        return false;
    }

    // Deployed Firebase callables return either a specific error message or uppercase "INTERNAL"
    // on unhandled exceptions; browser CORS 404 network rejections always yield lowercase "internal".
    const msg = String(err?.message || '').trim();
    if (code === 'functions/internal' && msg && msg !== 'internal') {
        return false;
    }

    const url = resolveCallableEndpointUrl(functionsInstance, fnName);
    if (!url || typeof fetchImpl !== 'function') {
        return false;
    }

    const now = Date.now();
    const cached = endpointStatusCache.get(fnName);
    if (cached && now - cached.checkedAt < CACHE_TTL_MS) {
        return cached.undeployed;
    }

    try {
        const resp = await fetchImpl(url, { method: 'OPTIONS' });
        const undeployed = resp.status === 404 || resp.status === 501;
        endpointStatusCache.set(fnName, { undeployed, checkedAt: now });
        return undeployed;
    } catch {
        // Online browser CORS rejection against callable URL means endpoint does not exist / is undeployed
        endpointStatusCache.set(fnName, { undeployed: true, checkedAt: now });
        return true;
    }
}

export function formatCallableFailureMessage(err, unavailable, actionLabel = 'complete this action', fnName = '') {
    if (unavailable) {
        const fnSuffix = fnName ? ` (${fnName})` : '';
        return `Cloud Function${fnSuffix} is not deployed or unreachable on this Firebase project. Deploy Cloud Functions or run against local Firebase Emulators to ${actionLabel}.`;
    }
    return err?.message || `Unable to ${actionLabel}.`;
}
