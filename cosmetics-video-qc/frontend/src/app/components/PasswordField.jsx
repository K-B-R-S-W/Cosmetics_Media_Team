"use client";

import { useState } from "react";
import { Eye, EyeOff } from "lucide-react";
import { authInput, authLabel } from "./authStyles";

/** Password input with its own show/hide toggle. */
export default function PasswordField({
  id,
  label,
  value,
  onChange,
  inputRef = null,
  autoComplete = "new-password",
  describedBy = undefined,
  disabled = false,
}) {
  const [visible, setVisible] = useState(false);

  return (
    <div style={{ marginBottom: "16px" }}>
      <label htmlFor={id} style={authLabel}>
        {label}
      </label>
      <div style={{ position: "relative" }}>
        <input
          id={id}
          ref={inputRef}
          type={visible ? "text" : "password"}
          value={value}
          onChange={onChange}
          autoComplete={autoComplete}
          aria-describedby={describedBy}
          disabled={disabled}
          required
          style={{ ...authInput, marginBottom: 0, paddingRight: "46px" }}
        />
        <button
          type="button"
          aria-label={visible ? "Hide password" : "Show password"}
          aria-pressed={visible}
          onClick={() => setVisible((current) => !current)}
          style={{
            position: "absolute",
            right: "6px",
            top: "50%",
            transform: "translateY(-50%)",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            padding: "6px",
            border: "none",
            background: "transparent",
            color: "var(--text-muted)",
            cursor: "pointer",
            borderRadius: "6px",
          }}
        >
          {visible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
        </button>
      </div>
    </div>
  );
}
