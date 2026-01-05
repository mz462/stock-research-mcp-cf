/**
 * KV-based cache service
 */

export interface CacheConfig {
	QUOTE: number;
	NEWS: number;
	FUNDAMENTALS: number;
	PROFILE: number;
	MACRO: number;
	TECHNICALS: number;
	ANALYSTS: number;
}

export const CACHE_TTL: CacheConfig = {
	QUOTE: 60, // 1 min
	NEWS: 900, // 15 min
	FUNDAMENTALS: 86400, // 24 hours
	PROFILE: 86400, // 24 hours
	MACRO: 86400, // 24 hours
	TECHNICALS: 300, // 5 min
	ANALYSTS: 21600, // 6 hours
};

interface CachedValue<T> {
	data: T;
	expiresAt: number;
}

export async function getOrFetch<T>(
	kv: KVNamespace | undefined,
	key: string,
	ttl: number,
	fetchFn: () => Promise<T>,
): Promise<T> {
	// Try cache first
	if (kv) {
		try {
			const cached = await kv.get(key, "json");
			if (cached) {
				const { data, expiresAt } = cached as CachedValue<T>;
				if (Date.now() < expiresAt) {
					return data;
				}
			}
		} catch {
			// Cache miss or error, continue to fetch
		}
	}

	// Fetch fresh data
	const data = await fetchFn();

	// Store in cache
	if (kv && data !== null && data !== undefined) {
		try {
			const cacheValue: CachedValue<T> = {
				data,
				expiresAt: Date.now() + ttl * 1000,
			};
			await kv.put(key, JSON.stringify(cacheValue), { expirationTtl: ttl });
		} catch {
			// Ignore cache write errors
		}
	}

	return data;
}
