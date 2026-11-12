import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  degradedStageCount,
  degradedStageKeys,
  extractReportWarnings,
  mapRunAudit,
} from "../src/lib/reportMapping.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const fixture = JSON.parse(
  fs.readFileSync(path.join(HERE, "..", "..", "shared", "degraded_cases.json"), "utf8"),
);

for (const item of fixture) {
  test(`shared degraded case: ${item.name}`, () => {
    const reportData = {
      status: item.report.status,
      runAudit: mapRunAudit(item.report.artifacts?.audit),
      warnings: extractReportWarnings(item.report),
    };
    assert.deepEqual(degradedStageKeys(reportData), item.expectedKeys);
    assert.equal(degradedStageCount(reportData) > 0, item.expectedDegraded);
  });
}
