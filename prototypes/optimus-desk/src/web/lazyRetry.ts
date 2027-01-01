const RETRY_PARAM = "again";

/**
 * Wraps a dynamic import factory for React.lazy so a stale open tab whose hashed lazy chunk was
 * replaced by a newer deploy recovers once by navigating to fresh HTML (`?again=1`, bypassing SW).
 */
export function retryChunk<T>(load: () => Promise<T>): () => Promise<T> {
  return async () => {
    try {
      return await load();
    } catch (error) {
      if (typeof window !== "undefined") {
        try {
          const nextUrl = new URL(window.location.href);
          if (!nextUrl.searchParams.has(RETRY_PARAM)) {
            nextUrl.searchParams.set(RETRY_PARAM, "1");
            window.location.replace(nextUrl.toString());
            return new Promise<T>(() => {});
          }
        } catch {
          // Invalid location or blocked navigation; fall through to the error boundary.
        }
      }
      throw error;
    }
  };
}
