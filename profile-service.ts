type AccountResponse = {
  account?: null | { type?: string; planType?: string | null };
};

export function buildAccountIdentity(response?: AccountResponse | null) {
  const account = response?.account;
  const rawType = account?.type;
  const type = rawType === "chatgpt" || rawType === "apiKey" || rawType === "amazonBedrock" ? rawType : "unknown";
  const planType = typeof account?.planType === "string" ? account.planType.trim().slice(0, 64) || null : null;
  return { type, planType };
}

export function createAccountIdentityLoader<T>(load: (refresh: boolean) => Promise<T>, ttlMs = 5 * 60_000) {
  let generation = 0;
  let cache: { generation: number; expiresAt: number; value: T } | null = null;
  let inFlight: { generation: number; promise: Promise<T> } | null = null;

  const invalidate = () => {
    generation += 1;
    cache = null;
    inFlight = null;
  };

  const get = (refresh = false) => {
    if (refresh) invalidate();
    const currentGeneration = generation;
    if (cache && cache.generation === currentGeneration && cache.expiresAt > Date.now()) return Promise.resolve(cache.value);
    if (inFlight?.generation === currentGeneration) return inFlight.promise;
    const promise = load(refresh).then(value => {
      if (generation === currentGeneration) cache = { generation: currentGeneration, expiresAt: Date.now() + ttlMs, value };
      return value;
    }).finally(() => {
      if (inFlight?.promise === promise) inFlight = null;
    });
    inFlight = { generation: currentGeneration, promise };
    return promise;
  };

  return { get, invalidate };
}
