"use client";

import ErrorPanel from "../../../components/ErrorPanel";

/** A single competitor report failing must not take the reports list down. */
export default function CompetitorReportError({ error, reset }) {
  return <ErrorPanel error={error} reset={reset} scope="the competitor report page" />;
}
