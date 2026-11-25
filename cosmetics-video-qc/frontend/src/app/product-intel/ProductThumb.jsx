export default function ProductThumb({ name = "", size = 36 }) {
  const initials = String(name)
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((word) => word[0])
    .join("")
    .toUpperCase();
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-grid",
        placeItems: "center",
        width: size,
        height: size,
        flex: `0 0 ${size}px`,
        borderRadius: 9,
        background: "linear-gradient(135deg, rgba(6,182,212,0.22), rgba(168,85,247,0.18))",
        border: "1px solid rgba(148,163,184,0.22)",
        color: "#a5f3fc",
        fontSize: Math.max(10, Math.round(size * 0.3)),
        fontWeight: 800,
        letterSpacing: 0.4,
      }}
    >
      {initials || "PI"}
    </span>
  );
}
