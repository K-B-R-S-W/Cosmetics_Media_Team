"use client";

import ErrorPanel from "./components/ErrorPanel";

/** App Router global error boundary: any unhandled render error lands here. */
export default function GlobalError({ error, reset }) {
  return <ErrorPanel error={error} reset={reset} scope="the application" />;
}
