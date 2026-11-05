"use client";

import ErrorPanel from "../components/ErrorPanel";

/** Competitor Intelligence boundary: a failed render keeps the sidebar usable. */
export default function CompetitorsError({ error, reset }) {
  return <ErrorPanel error={error} reset={reset} scope="the competitor intelligence page" />;
}
