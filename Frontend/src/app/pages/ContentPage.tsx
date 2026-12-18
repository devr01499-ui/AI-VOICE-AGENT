import { Fragment, type MouseEvent, type ReactNode } from "react";
import { motion } from "motion/react";
import { ArrowLeft, ArrowRight, BookOpen, Clock } from "lucide-react";
import CONTENT from "../data/contentPages.json";
import SEO_PAGES_FILE from "../data/seoPages.json";
import { fillContentFacts, PLAN_TABLE } from "../lib/contentFacts";
import { resolveRoute, type Page } from "../lib/routes";

/**
 * Blog posts and search landing pages from data/contentPages.json. scripts/prerender-seo.js writes the
 * same blocks into the crawler HTML, so search engines, AI assistants and visitors read the same words.
 */

type Block =
  | { h2: string }
  | { p: string }
  | { ul: string[] }
  | { ol: string[] }
  | { faq: { q: string; a: string }[] }
  | { table: { head: string[]; rows: string[][] } }
  | { dialogue: { speaker: string; text: string }[] }
  | { planTable: true }
  | { cta: true };

export interface ContentEntry {
  kind: "blog" | "landing";
  readTime?: string;
  eyebrow?: string;
  published?: string;
  updated?: string;
  summary: string;
  blocks: Block[];
  related?: [string, string][];
}

const PAGES = (CONTENT as unknown as { pages: Record<string, ContentEntry> }).pages;
const SEO = SEO_PAGES_FILE.pages as Record<string, { h1: string } | undefined>;

interface ContentPageProps {
  slug: string;
  setPage: (p: Page, extraId?: string) => void;
}

export default function ContentPage({ slug, setPage }: ContentPageProps) {
  const entry = PAGES[slug];
  if (!entry) return null;
  const h1 = SEO[slug]?.h1 ?? "";
  const isBlog = entry.kind === "blog";

  // Internal links stay inside the app; the href keeps them crawlable.
  const go = (e: MouseEvent<HTMLAnchorElement>, href: string) => {
    if (!href.startsWith("/") || href === "/signup") return;
    e.preventDefault();
    const route = resolveRoute(href);
    setPage(route.page, route.industryId ?? route.topicId ?? route.contentId ?? undefined);
    window.scrollTo({ top: 0 });
  };

  const inline = (text: string): ReactNode[] =>
    fillContentFacts(text)
      .split(/(\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g)
      .filter(Boolean)
      .map((part, i) => {
        const bold = part.match(/^\*\*([^*]+)\*\*$/);
        if (bold) return <strong key={i}>{bold[1]}</strong>;
        const link = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
        if (link) {
          return (
            <a key={i} href={link[2]} onClick={(e) => go(e, link[2])} className="font-semibold text-[color:var(--pa-accent,#059669)] underline underline-offset-2 hover:text-[color:var(--pa-accent,#047857)]">
              {link[1]}
            </a>
          );
        }
        return <Fragment key={i}>{part}</Fragment>;
      });

  const table = (head: string[], rows: string[][]) => (
    <div className="overflow-x-auto border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)]">
      <table className="w-full text-sm text-left">
        <thead className="bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)]">
          <tr>{head.map((h, i) => <th key={i} scope="col" className="px-4 py-3 font-bold">{h}</th>)}</tr>
        </thead>
        <tbody>
          {rows.map((r, ri) => (
            <tr key={ri} className="border-t border-[color:var(--pa-line,#CBC8BE)]">
              {r.map((c, ci) => ci === 0
                ? <th key={ci} scope="row" className="px-4 py-3 font-semibold text-[color:var(--pa-ink,#121212)] align-top">{inline(c)}</th>
                : <td key={ci} className="px-4 py-3 align-top">{inline(c)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );

  const cta = (
    <div className="bg-[color:var(--pa-panel,#121212)] text-white rounded-[var(--pa-r-card,2px)] p-6 md:p-8 space-y-4">
      <p className="text-xl md:text-2xl font-bold">Build your first agent free</p>
      <p className="text-sm text-[color:var(--pa-faint,#D1D5DB)] leading-relaxed">
        Create an account, pick a template and chat with your agent in the browser. Real calls start when you buy a plan, {fillContentFacts("{lowestPlan}")}, on your own +91 number from your carrier account.
      </p>
      <div className="flex flex-wrap gap-3">
        <a href="/signup" className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#059669] hover:bg-[#047857] text-white text-sm font-bold rounded-[var(--pa-r-btn,2px)] transition-colors">
          Create free account <ArrowRight className="w-4 h-4" />
        </a>
        <a href="/pricing" onClick={(e) => go(e, "/pricing")} className="inline-flex items-center gap-2 px-5 py-2.5 border border-white/40 hover:bg-white/10 text-white text-sm font-bold rounded-[var(--pa-r-btn,2px)] transition-colors">
          See pricing
        </a>
      </div>
    </div>
  );

  const renderBlock = (b: Block, i: number) => {
    if ("h2" in b) return <h2 key={i} className="text-2xl font-bold text-[color:var(--pa-ink,#121212)] mt-8 mb-4">{b.h2}</h2>;
    if ("p" in b) return <p key={i}>{inline(b.p)}</p>;
    if ("ul" in b) return <ul key={i} className="list-disc pl-6 space-y-2">{b.ul.map((t, j) => <li key={j}>{inline(t)}</li>)}</ul>;
    if ("ol" in b) return <ol key={i} className="list-decimal pl-6 space-y-2">{b.ol.map((t, j) => <li key={j}>{inline(t)}</li>)}</ol>;
    if ("table" in b) return <Fragment key={i}>{table(b.table.head, b.table.rows)}</Fragment>;
    if ("planTable" in b) return <Fragment key={i}>{table(PLAN_TABLE.head, PLAN_TABLE.rows)}</Fragment>;
    if ("dialogue" in b) {
      return (
        <div key={i} className="border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] p-5 space-y-3">
          {b.dialogue.map((d, j) => (
            <p key={j} className="text-sm"><strong className="text-[color:var(--pa-ink,#121212)]">{d.speaker}:</strong> {d.text}</p>
          ))}
        </div>
      );
    }
    if ("faq" in b) {
      return (
        <Fragment key={i}>
          <h2 className="text-2xl font-bold text-[color:var(--pa-ink,#121212)] mt-8 mb-4">Frequently Asked Questions</h2>
          <div className="space-y-4">
            {b.faq.map((f, j) => (
              <div key={j} className="border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-5 bg-[color:var(--pa-card2,#DFDCD4)]">
                <h3 className="font-bold text-[color:var(--pa-ink,#121212)] mb-2">Q: {f.q}</h3>
                <p className="text-sm text-[color:var(--pa-body,#262523)]">A: {inline(f.a)}</p>
              </div>
            ))}
          </div>
        </Fragment>
      );
    }
    if ("cta" in b) return <Fragment key={i}>{cta}</Fragment>;
    return null;
  };

  return (
    <div className="min-h-screen bg-[color:var(--pa-page,#E5E3DC)] text-[color:var(--pa-body,#262523)] pt-28 pb-20 px-6 font-sans">
      <div className="max-w-4xl mx-auto">
        {isBlog ? (
          <a
            href="/blog"
            onClick={(e) => go(e, "/blog")}
            className="inline-flex items-center gap-2 text-xs font-mono font-bold text-[color:var(--pa-ink,#121212)] mb-8 px-4 py-2 bg-[color:var(--pa-card2,#DFDCD4)] rounded-[var(--pa-r-btn,2px)] border border-[color:var(--pa-line,#CBC8BE)] hover:bg-[color:var(--pa-card3,#D5D2C9)] transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Back to Knowledge Hub
          </a>
        ) : null}

        <motion.article
          initial={{ opacity: 0, y: 15 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.5 }}
          className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 md:p-12 space-y-8"
        >
          <div className="space-y-4">
            {isBlog ? (
              <div className="flex items-center gap-3 text-xs text-[color:var(--pa-mute,#5E5D57)] font-mono font-bold">
                <span className="flex items-center gap-1.5"><BookOpen className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" /> Claritiy Voice Team</span>
                {entry.readTime ? <><span>·</span><span className="flex items-center gap-1.5"><Clock className="w-3.5 h-3.5 text-[color:var(--pa-ink,#121212)]" /> {entry.readTime}</span></> : null}
              </div>
            ) : (
              <p className="text-[11px] font-mono font-bold uppercase tracking-widest text-[color:var(--pa-accent,#059669)]">{entry.eyebrow}</p>
            )}
            <h1 className="text-3xl md:text-5xl font-extrabold text-[color:var(--pa-ink,#121212)] leading-tight">{h1}</h1>
            {!isBlog ? (
              <div className="flex flex-wrap gap-3 pt-2">
                <a href="/signup" className="inline-flex items-center gap-2 px-5 py-2.5 bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#262523)] text-[color:var(--pa-on-solid,#fff)] text-sm font-bold rounded-[var(--pa-r-btn,2px)] transition-colors">
                  Create free account <ArrowRight className="w-4 h-4" />
                </a>
                <a href="/how-it-works" onClick={(e) => go(e, "/how-it-works")} className="inline-flex items-center gap-2 px-5 py-2.5 border border-[color:var(--pa-line,#CBC8BE)] bg-[color:var(--pa-card2,#DFDCD4)] hover:bg-[color:var(--pa-card3,#D5D2C9)] text-[color:var(--pa-ink,#121212)] text-sm font-bold rounded-[var(--pa-r-btn,2px)] transition-colors">
                  See how it works
                </a>
              </div>
            ) : null}
          </div>

          <div className="bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 font-medium text-[color:var(--pa-body,#262523)] leading-relaxed">
            <p className="text-xs font-bold text-[color:var(--pa-ink,#121212)] font-mono uppercase tracking-wider mb-2">{isBlog ? "Direct Answer Summary" : "In short"}</p>
            {inline(entry.summary)}
          </div>

          <div className="space-y-6 text-[color:var(--pa-body,#262523)] leading-relaxed">
            {entry.blocks.map(renderBlock)}
          </div>

          {entry.related?.length ? (
            <nav aria-label="Related pages" className="border-t border-[color:var(--pa-line,#CBC8BE)] pt-6">
              <p className="text-xs font-bold text-[color:var(--pa-ink,#121212)] font-mono uppercase tracking-wider mb-3">Related</p>
              <ul className="flex flex-wrap gap-2">
                {entry.related.map(([href, label]) => (
                  <li key={href}>
                    <a href={href} onClick={(e) => go(e, href)} className="inline-block px-3 py-1.5 text-sm bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-btn,2px)] text-[color:var(--pa-ink,#121212)] hover:bg-[color:var(--pa-card3,#D5D2C9)]">
                      {label}
                    </a>
                  </li>
                ))}
              </ul>
            </nav>
          ) : null}
        </motion.article>
      </div>
    </div>
  );
}
