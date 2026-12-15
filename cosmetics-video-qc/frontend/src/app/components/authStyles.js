import { BRAND } from "@/lib/brand";
/**
 * The login page look, shared by the invite/recovery and forgot-password
 * pages: fixed dark backdrop, centered card, uppercase labels, same button.
 */
export const authOverlay = {
  position: "fixed",
  inset: 0,
  zIndex: 1000,
  backgroundColor: "var(--bg-primary)",
  backgroundImage: BRAND.authBackground,
  backgroundSize: "cover",
  backgroundPosition: "center",
  backgroundRepeat: "no-repeat",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "24px",
  overflowY: "auto",
};

export const authCard = {
  width: "100%",
  maxWidth: "400px",
  background: "var(--bg-card)",
  border: "1px solid var(--border-subtle)",
  borderRadius: "var(--radius-lg)",
  boxShadow: "var(--glass-shadow)",
  padding: "32px",
  margin: "auto",
};

export const authBrandRow = {
  display: "flex",
  alignItems: "center",
  gap: "12px",
  marginBottom: "22px",
};

export const authBrandName = {
  fontSize: "16px",
  fontWeight: 800,
  letterSpacing: "-0.3px",
  color: "var(--text-primary)",
};

export const authBrandSub = {
  fontSize: "10px",
  fontWeight: 700,
  letterSpacing: "0.08em",
  color: "var(--text-muted)",
  marginTop: "2px",
};

export const authTitle = {
  fontSize: "20px",
  fontWeight: 800,
  lineHeight: 1.35,
  marginBottom: "6px",
  color: "var(--text-primary)",
};

export const authSubtitle = {
  fontSize: "13px",
  lineHeight: 1.55,
  color: "var(--text-secondary)",
  marginBottom: "20px",
};

export const authLabel = {
  display: "block",
  fontSize: "12px",
  fontWeight: 700,
  letterSpacing: "0.04em",
  textTransform: "uppercase",
  color: "var(--text-muted)",
  marginBottom: "6px",
};

export const authInput = {
  width: "100%",
  padding: "11px 12px",
  borderRadius: "var(--radius-sm)",
  border: "1px solid var(--border-subtle)",
  background: "var(--bg-tertiary)",
  color: "var(--text-primary)",
  fontSize: "14px",
  marginBottom: "16px",
};

export const authButton = {
  width: "100%",
  padding: "12px",
  borderRadius: "var(--radius-sm)",
  border: "none",
  background: "linear-gradient(135deg, var(--accent-fill), var(--accent-purple))",
  color: "#fff",
  fontWeight: 700,
  fontSize: "14px",
  cursor: "pointer",
};

export const authTextLink = {
  color: "var(--text-secondary)",
  fontSize: "13px",
  fontWeight: 600,
  textDecoration: "underline",
};

export const authMuted = {
  fontSize: "11px",
  lineHeight: 1.5,
  color: "var(--text-muted)",
};

export const authError = {
  color: "var(--must-fix)",
  fontSize: "13px",
  lineHeight: 1.5,
  marginBottom: "14px",
};

export const authNotice = {
  color: "var(--pass)",
  fontSize: "13px",
  lineHeight: 1.5,
  marginBottom: "14px",
};

export const authRules = {
  listStyle: "none",
  display: "flex",
  flexDirection: "column",
  gap: "5px",
  margin: "0 0 16px",
  padding: 0,
  fontSize: "12px",
};
