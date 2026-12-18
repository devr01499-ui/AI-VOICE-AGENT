import { type MouseEvent } from "react";
import { ArrowRight, ExternalLink } from "lucide-react";
import DATA from "../data/competitors.json";
import SEO_PAGES_FILE from "../data/seoPages.json";
import { usePublicPlans, formatInr, effectiveRate, concurrencyText, PLAN_VALIDITY_DAYS } from "../lib/plans";
import { type Page } from "../lib/routes";

/**
 * /compare: Claritiy Voice next to ten AI voice agent platforms. Competitor facts come only from
 * data/competitors.json (copied from each company's own site, with the source links); our own column
 * is built from the live plan values, so it can never drift from what customers are charged.
 * scripts/prerender-seo.js writes the same facts into the crawler HTML.
 */

type FactKey = "pricing" | "entry" | "perMinute" | "included" | "free" | "concurrency" | "languages" | "security" | "signup";
interface Platform {
  id: string;
  name: string;
  site: string;
  region: string;
  facts: Record<FactKey, string>;
  sources: { label: string; url: string }[];
}

const ROWS = DATA.rows as { key: FactKey; label: string }[];
const COMPETITORS = DATA.competitors as Platform[];
const SEO = (SEO_PAGES_FILE as { pages: Record<string, { h1: string }> }).pages;

/** Our languages: the agent editor's options (SinglePromptStudio LANGUAGE_OPTIONS). */
const OUR_LANGUAGES = "English, Hindi, Bengali, Kannada, Malayalam, Gujarati and Tamil, plus automatic detection (Hinglish included).";

export default function Compare({ setPage }: { setPage: (p: Page) => void }) {
  const plans = usePublicPlans();
  const byPrice = [...plans].sort((a, b) => a.price - b.price);
  const rates = plans.map((p) => Number(effectiveRate(p)));
  const lowest = byPrice[0];

  const ours: Platform = {
    id: "claritiy",
    name: "Claritiy Voice",
    site: "/pricing",
    region: "India",
    facts: {
      pricing: `One-time minute packs, valid ${PLAN_VALIDITY_DAYS} days. No monthly subscription or auto-renewal.`,
      entry: lowest ? `${formatInr(lowest.price)} for ${lowest.minutes.toLocaleString("en-IN")} minutes (${lowest.name}).` : "See pricing.",
      perMinute: rates.length
        ? `₹${Math.min(...rates).toFixed(2)}–₹${Math.max(...rates).toFixed(2)} per minute effective, by plan (${byPrice.map((p) => `${p.name} ${formatInr(p.price)}`).join(", ")}). GST shown on the invoice.`
        : "See pricing.",
      included: "Speech recognition, AI and voice in one price. Use your own +91 number from your carrier account.",
      free: "No free call minutes. Creating an account and building agents is free; calls need a plan.",
      concurrency: `${concurrencyText(plans)}.`,
      languages: OUR_LANGUAGES,
      security: "No third-party certification (SOC 2 / ISO) published yet. Batch calls skip your opt-out list, recording off by default with a spoken notice when on.",
      signup: "Self-serve sign-up; pay online in INR.",
    },
    sources: [{ label: "Claritiy Voice pricing", url: "/pricing" }],
  };

  const go = (e: MouseEvent<HTMLAnchorElement>, page: Page) => {
    e.preventDefault();
    setPage(page);
    window.scrollTo({ top: 0 });
  };

  const sourceLinks = (p: Platform) => (
    <ul className="flex flex-wrap gap-x-4 gap-y-1">
      {p.sources.map((s) => (
        <li key={s.url}>
          {s.url.startsWith("/") ? (
            <a href={s.url} onClick={(e) => go(e, "pricing")} className="text-xs font-semibold text-[color:var(--pa-accent,#059669)] underline underline-offset-2 hover:text-[color:var(--pa-accent,#047857)]">{s.label}</a>
          ) : (
            <a href={s.url} target="_blank" rel="nofollow noopener noreferrer" className="inline-flex items-center gap-1 text-xs font-semibold text-[color:var(--pa-accent,#059669)] underline underline-offset-2 hover:text-[color:var(--pa-accent,#047857)] break-all">
              {s.label} <ExternalLink className="w-3 h-3 shrink-0" aria-hidden="true" />
            </a>
          )}
        </li>
      ))}
    </ul>
  );

  const all = [ours, ...COMPETITORS];

  return (
    <div className="min-h-screen bg-[color:var(--pa-page,#E5E3DC)] text-[color:var(--pa-body,#262523)] pt-28 pb-20 px-4 sm:px-6 font-sans" data-testid="compare-page">
      <div className="max-w-6xl mx-auto space-y-10">
        <header className="space-y-4">
          <p className="text-[11px] font-mono font-bold uppercase tracking-widest text-[color:var(--pa-accent,#059669)]">Compare</p>
          <h1 className="text-3xl md:text-5xl font-medium text-[color:var(--pa-ink,#121212)] tracking-tight leading-[1.1]">{SEO.compare.h1}</h1>
          <p className="text-base md:text-lg leading-relaxed max-w-3xl">
            Pricing and features of ten AI voice agent platforms, side by side with Claritiy Voice. Every competitor figure is copied
            from that company's own website, with the page linked, and was checked on <strong>{DATA.checkedOnText}</strong>.
          </p>
          <p className="text-sm leading-relaxed max-w-3xl text-[color:var(--pa-mute,#5E5D57)]">
            Prices are shown in the currency each company publishes ($ or ₹); we do not convert them. Many platforms charge
            separately for the AI model, voice or phone line, so read "What the price covers" before comparing per-minute figures.
            Prices change: follow the source links for the current numbers.
          </p>
        </header>

        <section aria-labelledby="glance" className="space-y-4">
          <h2 id="glance" className="text-2xl font-bold text-[color:var(--pa-ink,#121212)]">At a glance</h2>
          <div className="overflow-x-auto border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card,#EBE9E2)]">
            <table className="w-full min-w-[760px] text-sm text-left" data-testid="compare-table">
              <thead className="bg-[color:var(--pa-card2,#DFDCD4)] text-[color:var(--pa-ink,#121212)]">
                <tr>
                  <th scope="col" className="px-4 py-3 font-bold">Platform</th>
                  <th scope="col" className="px-4 py-3 font-bold">Per-minute price</th>
                  <th scope="col" className="px-4 py-3 font-bold">Calls at the same time</th>
                  <th scope="col" className="px-4 py-3 font-bold">Languages</th>
                </tr>
              </thead>
              <tbody>
                {all.map((p) => (
                  <tr key={p.id} className={`border-t border-[color:var(--pa-line,#CBC8BE)] ${p.id === "claritiy" ? "bg-[color:var(--pa-card2,#DFDCD4)]" : ""}`}>
                    <th scope="row" className="px-4 py-3 font-semibold text-[color:var(--pa-ink,#121212)] align-top whitespace-nowrap">
                      {p.name}
                      <span className="block text-[10px] font-mono font-bold uppercase tracking-wider text-[color:var(--pa-mute,#5E5D57)]">{p.region}</span>
                    </th>
                    <td className="px-4 py-3 align-top">{p.facts.perMinute}</td>
                    <td className="px-4 py-3 align-top">{p.facts.concurrency}</td>
                    <td className="px-4 py-3 align-top">{p.facts.languages}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        <section aria-labelledby="details" className="space-y-4">
          <h2 id="details" className="text-2xl font-bold text-[color:var(--pa-ink,#121212)]">Platform by platform</h2>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
            {all.map((p) => (
              <article
                key={p.id}
                id={p.id}
                data-testid={`compare-card-${p.id}`}
                className={`min-w-0 rounded-[var(--pa-r-card,2px)] p-5 md:p-6 space-y-4 ${p.id === "claritiy" ? "bg-[color:var(--pa-panel,#121212)] text-white border-2 border-[color:var(--pa-inkline,#121212)] lg:col-span-2" : "bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)]"}`}
              >
                <div className="flex items-baseline justify-between gap-3 flex-wrap">
                  <h3 className={`text-xl font-bold ${p.id === "claritiy" ? "text-white" : "text-[color:var(--pa-ink,#121212)]"}`}>{p.name}</h3>
                  <span className={`text-[10px] font-mono font-bold uppercase tracking-wider ${p.id === "claritiy" ? "text-[#34D399]" : "text-[color:var(--pa-mute,#5E5D57)]"}`}>{p.region}</span>
                </div>
                <dl className={`grid grid-cols-1 sm:grid-cols-[11rem_1fr] gap-x-4 gap-y-2 text-sm ${p.id === "claritiy" ? "lg:grid-cols-[11rem_1fr_11rem_1fr]" : ""}`}>
                  {ROWS.map((r) => (
                    <div key={r.key} className="contents">
                      <dt className={`font-semibold ${p.id === "claritiy" ? "text-[color:var(--pa-faint,#D1D5DB)]" : "text-[color:var(--pa-ink,#121212)]"}`}>{r.label}</dt>
                      <dd className="min-w-0 break-words mb-2 sm:mb-0">{p.facts[r.key]}</dd>
                    </div>
                  ))}
                </dl>
                <div className={`pt-3 border-t ${p.id === "claritiy" ? "border-white/20" : "border-[color:var(--pa-line,#CBC8BE)]"}`}>
                  <p className={`text-[11px] font-mono font-bold uppercase tracking-wider mb-1 ${p.id === "claritiy" ? "text-[color:var(--pa-faint,#D1D5DB)]" : "text-[color:var(--pa-mute,#5E5D57)]"}`}>
                    {p.id === "claritiy" ? "Source" : `Sources (read ${DATA.checkedOnText})`}
                  </p>
                  {sourceLinks(p)}
                </div>
              </article>
            ))}
          </div>
        </section>

        <section aria-labelledby="honest" className="grid grid-cols-1 md:grid-cols-2 gap-5">
          <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 space-y-3">
            <h2 id="honest" className="text-xl font-bold text-[color:var(--pa-ink,#121212)]">Where Claritiy Voice fits</h2>
            <ul className="list-disc pl-5 space-y-2 text-sm leading-relaxed">
              <li>Prices in rupees, paid once per minute pack: no monthly platform fee and no dollar billing.</li>
              <li>One price covers speech recognition, AI and voice; Vapi, Retell AI and ElevenLabs list the AI model, voice or telephony as separate charges.</li>
              <li>You use your own +91 number from your carrier account, which bills its call charges directly.</li>
            </ul>
          </div>
          <div className="bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-6 space-y-3">
            <h2 className="text-xl font-bold text-[color:var(--pa-ink,#121212)]">Where others are ahead today</h2>
            <ul className="list-disc pl-5 space-y-2 text-sm leading-relaxed">
              <li>Most platforms here run several calls at the same time; Claritiy Voice plans run {concurrencyText(plans).toLowerCase()}.</li>
              <li>Most list third-party security certifications such as SOC 2 or ISO 27001; Claritiy Voice has not published one yet.</li>
              <li>Several support more languages than the seven our agent editor offers.</li>
            </ul>
          </div>
        </section>

        <section className="text-xs leading-relaxed text-[color:var(--pa-mute,#5E5D57)] space-y-2 border-t border-[color:var(--pa-line,#CBC8BE)] pt-6" data-testid="compare-disclaimer">
          <p>
            Company and product names are trademarks of their owners. Claritiy Voice is not affiliated with, endorsed by or sponsored by
            any company on this page. The figures were copied from each company's public website on {DATA.checkedOnText} and are
            shown as published; some depend on the AI model, voice, region or contract you choose. "Not published" means we could not
            find the figure on the company's own pages.
          </p>
          <p>
            Spotted something out of date or wrong?{" "}
            <a href="/contact" onClick={(e) => go(e, "contact")} className="font-semibold text-[color:var(--pa-accent,#059669)] underline underline-offset-2">Tell us</a>{" "}
            and we will correct it.
          </p>
        </section>

        <div className="bg-[color:var(--pa-panel,#121212)] text-white rounded-[var(--pa-r-card,2px)] p-6 md:p-8 flex flex-col md:flex-row md:items-center md:justify-between gap-4">
          <div className="space-y-1">
            <p className="text-xl md:text-2xl font-bold">See the full plan details</p>
            <p className="text-sm text-[color:var(--pa-faint,#D1D5DB)]">
              {lowest ? `Plans from ${formatInr(lowest.price)} for ${lowest.minutes.toLocaleString("en-IN")} minutes, valid ${PLAN_VALIDITY_DAYS} days.` : "One-time minute plans in INR."}
            </p>
          </div>
          <a href="/pricing" onClick={(e) => go(e, "pricing")} className="inline-flex items-center gap-2 px-5 py-2.5 bg-[#059669] hover:bg-[#047857] text-white text-sm font-bold rounded-[var(--pa-r-btn,2px)] transition-colors self-start md:self-auto">
            View pricing <ArrowRight className="w-4 h-4" />
          </a>
        </div>
      </div>
    </div>
  );
}
