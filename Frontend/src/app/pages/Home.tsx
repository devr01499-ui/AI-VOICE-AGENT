import { motion, useScroll } from "motion/react";
import HomeHero from "../components/home/HomeHero";
import VoiceSamples from "../components/home/VoiceSamples";
import Capabilities from "../components/home/Capabilities";
import { CallRecord, Comparison, Directions, Faq, FinalCta, HowItWorks, PricingTeaser, Trust } from "../components/home/HomeSections";
import { SectionHead } from "../components/home/ui";
import IndustryShowroomGrid from "../components/showroom/IndustryShowroomGrid";

type Page = any;
interface HomeProps { setPage: (p: Page) => void; }

// Thin progress line under the navbar while the page scrolls.
function ScrollProgress() {
  const { scrollYProgress } = useScroll();
  return <motion.div className="fixed top-0 left-0 right-0 h-[2px] z-[999] origin-left bg-[#10B981]" style={{ scaleX: scrollYProgress }} />;
}

// Home page (redesign 2026-12-18). Order follows what buyers look for on voice AI sites: what it is and
// a call in action, hear it, what it does, how to start, proof of control (records, privacy), price,
// questions. Every statement describes the product as it works today (docs/COMPLIANCE_NOTES.md);
// examples are labelled as examples, and there are no customer logos or quotes we cannot show.
export default function Home({ setPage }: HomeProps) {
  return (
    // -mt: the shared page wrapper (App.tsx) adds pt-20 under the fixed navbar (55 px from md up, 61 px
    // below); the hero starts right under the navbar.
    <div className="overflow-hidden -mt-[19px] md:-mt-[25px] bg-[#E5E3DC]">
      <ScrollProgress />
      <HomeHero setPage={setPage} />
      <VoiceSamples setPage={setPage} />
      <Capabilities />
      <HowItWorks />
      <Directions />
      <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
        <SectionHead
          eyebrow="Industries"
          title="Start from a template made for your business."
          intro="Starting points for healthcare, finance, real estate, e-commerce, logistics, insurance, BPO, SaaS, education, recruitment, telecom and travel. Pick the closest one and change it to fit."
        />
        <IndustryShowroomGrid />
      </section>
      <CallRecord />
      <Trust setPage={setPage} />
      <Comparison setPage={setPage} />
      <PricingTeaser setPage={setPage} />
      <Faq setPage={setPage} />
      <FinalCta setPage={setPage} />
    </div>
  );
}
