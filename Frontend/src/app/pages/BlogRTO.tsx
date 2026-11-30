import ContentPage from "./ContentPage";
import type { Page } from "../lib/routes";

// The article text lives in data/contentPages.json, shared with the crawler HTML (scripts/prerender-seo.js).
export default function BlogRTO({ setPage }: { setPage: (p: Page, extraId?: string) => void }) {
  return <ContentPage slug="blog/how-to-reduce-cod-rto" setPage={setPage} />;
}
