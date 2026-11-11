export const QC_AI_FINDINGS_KEY = "qc_ai_findings";

// The API accepts exactly these two values; anything else is a 400.
export function isValidAiFindersState(value) {
  return value === "on" || value === "off";
}

export function normaliseAiFindersState(value) {
  if (isValidAiFindersState(value)) return value;
  if (value && typeof value === "object" && isValidAiFindersState(value.state)) return value.state;
  return "off";
}
