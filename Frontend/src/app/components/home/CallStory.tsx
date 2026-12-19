import { useEffect, useRef, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CalendarCheck, Check, FileText, MessageCircle, PhoneIncoming } from "lucide-react";
import LazyLottie from "../animation/LazyLottie";
import { checkDrawLottie, pulseRingsLottie, voiceBarsLottie } from "./homeLotties";
import { DISPLAY, Reveal, SectionHead } from "./ui";

const RINGS = pulseRingsLottie("#34D399");
const BARS = voiceBarsLottie("#34D399");
const CHECK = checkDrawLottie("#34D399");

// One example call (a dental clinic), told in seven steps. Every step is something the product does
// today; the clinic, the numbers and the words are an example and labelled as one.
const STEPS = [
  { title: "Picks up, day or night.", body: "Every call to your number is answered, holidays included. No queue and no \"press 1 for appointments\"." },
  { title: "Speaks the caller's language.", body: "Hindi, English, Bengali, Kannada, Malayalam, Gujarati and Tamil, plus Hinglish. When the caller switches language, the agent switches with them." },
  { title: "Knows your business.", body: "Add your price list, policies or FAQ as PDF, TXT, CSV, Markdown or a web page. The agent answers from them, and offers a call-back when it is not sure." },
  { title: "Books the slot.", body: "Connected to Google Calendar, it checks free times and books the appointment while the caller is still on the line." },
  { title: "Stops when the caller cuts in.", body: "People interrupt. The agent stops talking, listens, and answers what was actually said." },
  { title: "Follows up on WhatsApp, after a yes.", body: "It asks before sending anything. Confirmations go from your own WhatsApp Business number with your approved template, only after the caller agrees." },
  { title: "Writes everything down.", body: "Every call gets a transcript, a summary and an outcome in Call History, ready to export as CSV or send to your systems by webhook." },
];

function Bubble({ who, children, delay = 0, cut = false }: { who: "agent" | "caller"; children: ReactNode; delay?: number; cut?: boolean }) {
  const reduced = useReducedMotion();
  const agent = who === "agent";
  return (
    <motion.div
      initial={reduced ? false : { opacity: 0, y: 10, scale: 0.97 }}
      animate={{ opacity: 1, y: 0, scale: 1 }}
      transition={{ duration: 0.45, delay: reduced ? 0 : delay, ease: [0.16, 1, 0.3, 1] }}
      className={`flex ${agent ? "justify-start" : "justify-end"}`}
    >
      <div className={`max-w-[86%] rounded-2xl px-3.5 py-2.5 text-[13px] leading-snug ${agent ? "rounded-tl-md bg-white/[0.07] text-white/90 border border-white/[0.06]" : "rounded-tr-md bg-[#34D399] text-[#04110B]"}`}>
        <span className={`block text-[10px] mb-0.5 ${agent ? "text-[#6EE7B7]" : "text-[#04110B]/60"}`}>{agent ? "Meera (AI agent)" : "Caller"}</span>
        <span className={cut ? "[mask-image:linear-gradient(90deg,#000_60%,transparent)]" : ""}>{children}</span>
      </div>
    </motion.div>
  );
}

function Chip({ children, icon: Icon = Check, delay = 0 }: { children: ReactNode; icon?: typeof Check; delay?: number }) {
  const reduced = useReducedMotion();
  return (
    <motion.span
      initial={reduced ? false : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ delay: reduced ? 0 : delay, duration: 0.4 }}
      className="inline-flex items-center gap-1.5 rounded-full border border-[#34D399]/30 bg-[#34D399]/10 px-2.5 py-1 text-[11px] text-[#A7F3D0]"
    >
      <Icon className="w-3 h-3" /> {children}
    </motion.span>
  );
}

/** What the phone shows at each step. */
function Screen({ step }: { step: number }) {
  switch (step) {
    case 0:
      return (
        <div className="space-y-4">
          <div className="relative mx-auto w-28 h-28 flex items-center justify-center">
            <LazyLottie animationData={RINGS} loop autoplay className="absolute -inset-6" />
            <div className="relative w-16 h-16 rounded-full bg-gradient-to-br from-[#34D399] to-[#0D9488] flex items-center justify-center shadow-[0_0_40px_rgba(52,211,153,0.5)]">
              <PhoneIncoming className="w-7 h-7 text-[#04110B]" />
            </div>
          </div>
          <p className="text-center text-xs text-white/60">Incoming call · answered by your agent</p>
          <Bubble who="agent" delay={0.3}>Namaste, Lotus Dental Clinic. Main Meera bol rahi hoon, kaise madad karun?</Bubble>
        </div>
      );
    case 1:
      return (
        <div className="space-y-3">
          <Bubble who="caller">Kal subah ka appointment mil jayega?</Bubble>
          <div className="flex flex-wrap gap-1.5 pt-2">
            {["हिन्दी", "English", "বাংলা", "ಕನ್ನಡ", "മലയാളം", "ગુજરાતી", "தமிழ்"].map((l, k) => (
              <motion.span key={l} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: k * 0.05 }} className="rounded-full border border-white/10 px-2.5 py-1 text-[11px] text-white/55">{l}</motion.span>
            ))}
          </div>
          <Chip delay={0.4}>Replying in Hinglish</Chip>
          <Bubble who="agent" delay={0.6}>Haan ji, bilkul. Kal subah kis time aana chahenge?</Bubble>
        </div>
      );
    case 2:
      return (
        <div className="space-y-3">
          <Bubble who="caller">Cleaning ka kitna lagta hai?</Bubble>
          <motion.div initial={{ opacity: 0, x: -10 }} animate={{ opacity: 1, x: 0 }} transition={{ delay: 0.25 }} className="rounded-2xl border border-white/10 bg-white/[0.04] p-3 flex items-center gap-3">
            <div className="w-9 h-11 rounded-md bg-gradient-to-b from-white/20 to-white/5 flex items-center justify-center"><FileText className="w-4 h-4 text-white/70" /></div>
            <div className="min-w-0">
              <p className="text-xs text-white/80">price-list.pdf</p>
              <p className="text-[11px] text-white/60">Scaling and cleaning · ₹800</p>
            </div>
          </motion.div>
          <Bubble who="agent" delay={0.5}>Scaling aur cleaning ₹800 ka hai. Kal ke liye book kar doon?</Bubble>
          <Chip delay={0.8} icon={FileText}>Answered from your document</Chip>
        </div>
      );
    case 3:
      return (
        <div className="space-y-3">
          <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-3.5">
            <div className="flex items-center justify-between">
              <p className="text-xs text-white/80">Tomorrow</p>
              <p className="text-[11px] text-white/60">Clinic calendar</p>
            </div>
            <div className="mt-3 grid grid-cols-2 gap-2">
              {[["10:00", "busy"], ["11:00", "pick"], ["12:30", "free"], ["15:00", "busy"]].map(([t, s], k) => (
                <motion.div
                  key={t}
                  initial={{ opacity: 0, y: 6 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: 0.1 + k * 0.08 }}
                  className={`rounded-xl px-3 py-2 text-xs ${s === "busy" ? "bg-white/[0.03] text-white/30 line-through" : s === "pick" ? "bg-[#34D399] text-[#04110B] font-medium" : "border border-white/15 text-white/80"}`}
                >
                  {t} {s === "pick" && "· booked"}
                </motion.div>
              ))}
            </div>
          </div>
          <Bubble who="agent" delay={0.5}>Kal 11 baje book ho gaya. Kuch aur madad karun?</Bubble>
          <Chip delay={0.8} icon={CalendarCheck}>Added to Google Calendar</Chip>
        </div>
      );
    case 4:
      return (
        <div className="space-y-3">
          <Bubble who="agent" cut>Kal 11 baje, 12:30 aur shaam ko 4 baje bhi khaali hai, aur agar aap</Bubble>
          <Bubble who="caller" delay={0.35}>11 baje theek hai.</Bubble>
          <Chip delay={0.6}>Agent stopped and listened</Chip>
          <Bubble who="agent" delay={0.8}>Ji, 11 baje. Note kar liya.</Bubble>
        </div>
      );
    case 5:
      return (
        <div className="space-y-3">
          <Bubble who="agent">WhatsApp par confirmation bhej doon?</Bubble>
          <Bubble who="caller" delay={0.25}>Haan, bhej do.</Bubble>
          <motion.div initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: 0.55 }} className="rounded-2xl bg-[#0B2A1E] border border-[#25D366]/25 p-3">
            <p className="flex items-center gap-1.5 text-[11px] text-[#86EFAC]"><MessageCircle className="w-3.5 h-3.5" /> WhatsApp · Lotus Dental</p>
            <p className="mt-1.5 text-[13px] text-white/85 leading-snug">Your check-up at Lotus Dental is booked for tomorrow, 11:00 AM. Reply here to change it.</p>
          </motion.div>
          <Chip delay={0.8}>Sent after a clear yes</Chip>
        </div>
      );
    default:
      return (
        <div className="rounded-2xl border border-white/10 bg-white/[0.04] p-4">
          <div className="flex items-center gap-2">
            <LazyLottie animationData={CHECK} loop={false} autoplay className="w-8 h-8" />
            <div>
              <p className="text-sm text-white font-medium">Appointment booked</p>
              <p className="text-[11px] text-white/60">Outcome, set by the agent</p>
            </div>
          </div>
          <p className="mt-3 text-[12.5px] leading-relaxed text-white/70">Caller asked for a cleaning. Told the price from the price list, booked tomorrow 11:00, sent the WhatsApp confirmation after the caller agreed.</p>
          <dl className="mt-3 grid grid-cols-2 gap-2 text-[11px]">
            {[["Language", "Hinglish"], ["Duration", "1 min 12 s"], ["Minutes used", "2"], ["Transcript", "Saved"]].map(([k, v]) => (
              <div key={k} className="rounded-lg bg-white/[0.04] px-2.5 py-1.5">
                <dt className="text-white/60">{k}</dt>
                <dd className="text-white/85">{v}</dd>
              </div>
            ))}
          </dl>
        </div>
      );
  }
}

function Phone({ step }: { step: number }) {
  return (
    <div data-testid="story-phone" className="relative w-[330px] h-[620px] rounded-[48px] p-[10px] bg-[#0C110F] bg-gradient-to-b from-white/20 via-white/[0.06] to-white/[0.02] shadow-[0_60px_120px_-40px_rgba(16,185,129,0.45)]">
      <div className="relative h-full w-full rounded-[40px] bg-[#060B09] overflow-hidden">
        <div aria-hidden className="absolute inset-0 bg-[radial-gradient(80%_50%_at_50%_0%,rgba(16,185,129,0.18),transparent)]" />
        <div className="absolute top-2.5 left-1/2 -translate-x-1/2 w-24 h-6 rounded-full bg-black" />
        <div className="relative px-5 pt-14">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-full bg-gradient-to-br from-[#34D399] via-[#2DD4BF] to-[#FB923C]" />
            <div className="flex-1 min-w-0">
              <p className="text-sm text-white font-medium">Lotus Dental Clinic</p>
              <p className="text-[11px] text-white/60">Example call</p>
            </div>
            <LazyLottie animationData={BARS} loop autoplay className="w-8 h-5" />
          </div>
          <div className="mt-6">
            <AnimatePresence mode="wait">
              <motion.div key={step} initial={{ opacity: 0, y: 16 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -16 }} transition={{ duration: 0.35, ease: [0.16, 1, 0.3, 1] }}>
                <Screen step={step} />
              </motion.div>
            </AnimatePresence>
          </div>
        </div>
        <div className="absolute bottom-6 left-0 right-0 flex justify-center gap-1.5" aria-hidden>
          {STEPS.map((_, k) => (
            <span key={k} className={`h-1 rounded-full transition-all duration-500 ${k === step ? "w-6 bg-[#FB923C]" : "w-1.5 bg-white/20"}`} />
          ))}
        </div>
      </div>
    </div>
  );
}

export default function CallStory() {
  const [step, setStep] = useState(0);
  const refs = useRef<(HTMLElement | null)[]>([]);
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") return;
    // The step whose text crosses the middle of the screen is the one the phone shows.
    const io = new IntersectionObserver(
      (es) => es.forEach((e) => { if (e.isIntersecting) setStep(Number((e.target as HTMLElement).dataset.step)); }),
      { rootMargin: "-48% 0px -48% 0px" },
    );
    refs.current.forEach((r) => r && io.observe(r));
    return () => io.disconnect();
  }, []);
  return (
    <section className="relative py-16 lg:py-24 px-5 sm:px-6 lg:px-8 max-w-7xl mx-auto" data-testid="call-story">
      <SectionHead
        eyebrow="One call, start to finish"
        title={<>Not a chatbot on the phone. <span className={`${DISPLAY} text-white/40`}>A receptionist that never misses a call.</span></>}
        intro="Follow one example call to a dental clinic. Scroll, and the phone shows what the agent does at each moment."
      />
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-10">
        <ol className="relative">
          <span aria-hidden className="hidden lg:block absolute left-[15px] top-2 bottom-2 w-px bg-white/10" />
          <motion.span aria-hidden className="hidden lg:block absolute left-[15px] top-2 w-px bg-gradient-to-b from-[#34D399] to-[#FB923C] origin-top" animate={{ height: `${(step / (STEPS.length - 1)) * 100}%` }} transition={{ duration: 0.5 }} />
          {STEPS.map((s, k) => (
            <li key={s.title} ref={(el) => { refs.current[k] = el; }} data-step={k} className="relative lg:min-h-[62vh] flex lg:items-center pb-12 lg:pb-0">
              <div className="flex gap-5 w-full">
                <span className={`relative z-10 mt-1 w-8 h-8 flex-shrink-0 rounded-full flex items-center justify-center text-xs transition-colors duration-500 ${k === step ? "bg-[#F97316] text-white shadow-[0_0_24px_rgba(249,115,22,0.6)]" : k < step ? "bg-[#34D399] text-[#04110B]" : "bg-[#0B1410] border border-white/15 text-white/60"}`}>{k + 1}</span>
                <div className="flex-1 min-w-0">
                  <h3 className={`text-2xl sm:text-[2rem] leading-tight font-medium transition-colors duration-500 ${DISPLAY} ${k === step ? "text-white" : "text-white lg:text-white/45"}`}>{s.title}</h3>
                  <p className={`mt-3 text-base leading-relaxed max-w-md transition-colors duration-500 ${k === step ? "text-white/65" : "text-white/65 lg:text-white/55"}`}>{s.body}</p>
                  <Reveal className="lg:hidden mt-6 rounded-3xl border border-white/10 bg-[#060B09] p-4">
                    <p className="text-[11px] text-white/60 mb-3">Example call · Lotus Dental Clinic</p>
                    <Screen step={k} />
                  </Reveal>
                </div>
              </div>
            </li>
          ))}
        </ol>
        <div className="hidden lg:block">
          <div className="sticky top-24 h-[calc(100vh-7rem)] min-h-[640px] flex items-center justify-center">
            <Phone step={step} />
          </div>
        </div>
      </div>
    </section>
  );
}
