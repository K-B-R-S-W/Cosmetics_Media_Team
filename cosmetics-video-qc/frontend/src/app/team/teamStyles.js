export const button = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  gap: "6px",
  padding: "8px 14px",
  borderRadius: "9px",
  background: "rgba(255,255,255,0.04)",
  border: "1px solid var(--border-subtle)",
  color: "#fff",
  fontSize: "12px",
  fontWeight: 700,
  cursor: "pointer",
  textDecoration: "none",
};

export const primaryButton = {
  ...button,
  background: "linear-gradient(135deg, var(--accent-fill), var(--accent-deep))",
  border: "1px solid transparent",
};

export const field = {
  minWidth: 0,
  padding: "9px 11px",
  borderRadius: "9px",
  background: "#14151c",
  border: "1px solid var(--border-subtle)",
  color: "#fff",
  fontSize: "13px",
  colorScheme: "dark",
};

const TONES = {
  ok: ["rgba(16,185,129,0.10)", "rgba(16,185,129,0.35)", "#6ee7b7"],
  warn: ["rgba(245,158,11,0.10)", "rgba(245,158,11,0.40)", "#fcd34d"],
  error: ["rgba(239,68,68,0.12)", "rgba(239,68,68,0.35)", "#fca5a5"],
};

export function notice(tone) {
  const [background, border, color] = TONES[tone] || TONES.ok;
  return {
    display: "flex",
    alignItems: "center",
    gap: "10px",
    padding: "10px 14px",
    borderRadius: "10px",
    background,
    border: `1px solid ${border}`,
    color,
    fontSize: "13px",
    lineHeight: 1.5,
  };
}
