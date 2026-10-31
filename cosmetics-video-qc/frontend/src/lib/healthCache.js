export function createHealthCache(ttlMs = 2000) {
  let cached = null;
  let expiresAt = 0;
  let inFlight = null;

  return {
    async get(loader, now = Date.now()) {
      if (cached !== null && now < expiresAt) return cached;
      if (inFlight) return inFlight;
      inFlight = Promise.resolve()
        .then(loader)
        .then((value) => {
          cached = value;
          expiresAt = Date.now() + ttlMs;
          return value;
        })
        .catch((err) => {
          cached = null;
          expiresAt = 0;
          throw err;
        })
        .finally(() => {
          inFlight = null;
        });
      return inFlight;
    },
  };
}
