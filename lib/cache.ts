import { unstable_cache } from 'next/cache';

/**
 * Cache distribuído nativo do Next.js.
 * Substitui o Map() in-memory para funcionar perfeitamente em Serverless/Edge.
 * 
 * @param fetcher Função assíncrona que busca os dados (ex: chamadas do Supabase)
 * @param keys Array de strings para identificar o cache internamente
 * @param tags Array de tags para permitir invalidação sob demanda
 * @param ttlSeconds Segundos que o cache deve durar (revalidação baseada em tempo)
 */
class CacheFetcherError extends Error {
  constructor(public readonly original: unknown) {
    super('cache fetcher failed');
  }
}

export async function getCachedValue<T>(
  fetcher: () => Promise<T>,
  keys: string[],
  tags: string[],
  ttlSeconds: number = 3600 // Padrão: 1 hora
): Promise<T> {
  try {
    const getCachedData = unstable_cache(
      async () => {
        try {
          return await fetcher();
        } catch (e) {
          throw new CacheFetcherError(e);
        }
      },
      keys,
      {
        tags: tags,
        revalidate: ttlSeconds,
      }
    );

    return await getCachedData();
  } catch (error) {
    if (error instanceof CacheFetcherError) {
      throw error.original;
    }
    console.warn(`[Cache Fallback] Falha no cache distribuído para as keys [${keys.join(', ')}], executando fetcher direto:`, error);
    try {
      return await fetcher();
    } catch (fetchError) {
      console.error(`[Cache Fallback] Erro também no fetcher direto para as keys [${keys.join(', ')}]:`, fetchError);
      throw fetchError;
    }
  }
}