"use client";

import { createContext, useContext } from "react";

// null = no middleware decision (public pages, unit tests): nothing is hidden
// except owner-only items. The server enforces access; this only shapes the UI.
const AccessContext = createContext(null);

export function AccessProvider({ access, children }) {
  return <AccessContext.Provider value={access}>{children}</AccessContext.Provider>;
}

export function useAccess() {
  return useContext(AccessContext);
}
