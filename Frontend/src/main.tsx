// Must be first: in an owner support-view tab, keeps this tab's storage apart from the owner's own
// login before the Supabase client is created (lib/supportView.ts).
import "./app/lib/supportViewStorage";
// Must come next: captures the auth redirect details in the URL before the Supabase client clears them.
import "./app/lib/authRedirect";
import React from "react";
import { createRoot } from "react-dom/client";
import App from "./app/App.tsx";
import ErrorBoundary from "./app/components/common/ErrorBoundary.tsx";
import SupportViewEntry from "./app/components/platform/SupportViewEntry.tsx";
import { SUPPORT_VIEW_PATH } from "./app/lib/supportView";
import "./styles/index.css";

if (typeof window !== "undefined") {
  (window as any).React = React;
}

const isSupportViewEntry = typeof window !== "undefined" && window.location.pathname === SUPPORT_VIEW_PATH;

createRoot(document.getElementById("root")!).render(
  <ErrorBoundary>
    {isSupportViewEntry ? <SupportViewEntry /> : <App />}
  </ErrorBoundary>
);
