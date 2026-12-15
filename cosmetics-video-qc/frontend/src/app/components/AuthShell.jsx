"use client";

import Image from "next/image";
import { BRAND } from "@/lib/brand";
import {
  authBrandName,
  authBrandRow,
  authBrandSub,
  authCard,
  authOverlay,
  authSubtitle,
  authTitle,
} from "./authStyles";

/** The centered card used by the public auth pages. */
export default function AuthShell({ title, subtitle, children }) {
  return (
    <div style={authOverlay}>
      <div style={authCard}>
        <div style={authBrandRow}>
          <Image
            src={BRAND.logoSrc}
            unoptimized={BRAND.logoSrc.startsWith("data:")}
            alt={`${BRAND.name} logo`}
            width={40}
            height={40}
            style={{ objectFit: "contain", borderRadius: "8px" }}
            priority
          />
          <div>
            <p style={authBrandName}>{BRAND.name}</p>
            <p style={authBrandSub}>VIDEO ANALYZER</p>
          </div>
        </div>
        {title ? <h1 style={authTitle}>{title}</h1> : null}
        {subtitle ? <p style={authSubtitle}>{subtitle}</p> : null}
        {children}
      </div>
    </div>
  );
}
