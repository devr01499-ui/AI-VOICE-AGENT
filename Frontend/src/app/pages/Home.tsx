import { useEffect } from "react";
import { motion, useScroll } from "motion/react";
import AuroraHero from "../components/home/AuroraHero";
import CallStory from "../components/home/CallStory";
import VoiceGallery from "../components/home/VoiceGallery";
import { Campaigns, Developers, Faq, FinalCta, OneModel, Pricing, Privacy, ThreeSteps, UseCases } from "../components/home/AuroraSections";
import { VoicePlayerProvider } from "../components/home/voicePlayer";

type Page = any;
interface HomeProps { setPage: (p: Page) => void; }

// Film grain over the dark page, so the large gradients do not band. Inline SVG noise, no request.
const GRAIN = "url(\"data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)' opacity='0.55'/></svg>\")";

function ScrollProgress() {
  const { scrollYProgress } = useScroll();
  return <motion.div className="fixed top-0 left-0 right-0 h-[2px] z-[999] origin-left bg-gradient-to-r from-[#34D399] via-[#2DD4BF] to-[#FBBF24]" style={{ scaleX: scrollYProgress }} />;
}

// Home page, "Aurora" design (2026-12-18). A dark page with one shared voice player: the sphere in the
// hero moves with whatever preview is playing. Every statement describes the product as it works today
// (docs/COMPLIANCE_NOTES.md); examples are labelled as examples, and there are no customer logos or
// quotes we cannot show.
export default function Home({ setPage }: HomeProps) {
  // index.html marks <html> on "/" so the loading splash is dark; keep the mark only while home is shown,
  // so a later loading splash for a light page stays light.
  useEffect(() => {
    document.documentElement.classList.add("cv-dark-home");
    return () => document.documentElement.classList.remove("cv-dark-home");
  }, []);
  return (
    <VoicePlayerProvider>
      {/* -mt-20 cancels the shared page wrapper's pt-20 (App.tsx): the hero runs under the see-through navbar. */}
      <div className="relative overflow-x-clip -mt-20 bg-[#050807] text-white">
        <div aria-hidden className="pointer-events-none absolute inset-0 z-[1] opacity-[0.07] mix-blend-overlay" style={{ backgroundImage: GRAIN }} />
        <ScrollProgress />
        <AuroraHero setPage={setPage} />
        <CallStory />
        <VoiceGallery setPage={setPage} />
        <UseCases setPage={setPage} />
        <Campaigns />
        <OneModel setPage={setPage} />
        <Developers setPage={setPage} />
        <ThreeSteps />
        <Privacy setPage={setPage} />
        <Pricing setPage={setPage} />
        <Faq setPage={setPage} />
        <FinalCta setPage={setPage} />
      </div>
    </VoicePlayerProvider>
  );
}
