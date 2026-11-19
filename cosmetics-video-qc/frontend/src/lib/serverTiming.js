/**
 * Minimal Server-Timing builder. Durations only; never include row data or SQL.
 * Repeated names are allowed and shown in DevTools in the order they finished.
 */
export function createServerTiming() {
  const steps = [];
  return {
    async measure(name, work) {
      const started = performance.now();
      try {
        return await work;
      } finally {
        steps.push({ name: String(name), duration: performance.now() - started });
      }
    },
    header() {
      return steps
        .map(({ name, duration }) => `${name.replace(/[^A-Za-z0-9_.-]/g, "_")};dur=${duration.toFixed(1)}`)
        .join(", ");
    },
    apply(response) {
      if (steps.length) response.headers.set("Server-Timing", this.header());
      return response;
    },
  };
}
