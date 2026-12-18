import { useEffect, useState, type ReactNode } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { CheckCheck, FileText, PackageCheck, Phone, Users } from "lucide-react";
import { Reveal, SectionHead } from "./ui";
import { useInView } from "./HomeHero";

/** Cycles 0..n-1 every `ms` while on screen; holds at `still` with reduced motion. */
function useCycle(n: number, ms: number, still = n - 1) {
  const reduced = useReducedMotion();
  const [ref, inView] = useInView<HTMLDivElement>(0.3);
  const [i, setI] = useState(reduced ? still : 0);
  useEffect(() => {
    if (reduced || !inView) return;
    const t = setInterval(() => setI((p) => (p + 1) % n), ms);
    return () => clearInterval(t);
  }, [reduced, inView, n, ms]);
  return [ref, reduced ? still : i] as const;
}

function Card({ title, body, children, className = "", delay = 0 }: { title: string; body: string; children: ReactNode; className?: string; delay?: number }) {
  return (
    <Reveal delay={delay} className={`group rounded-[2px] border border-[#CBC8BE] bg-[#EBE9E2] p-2 flex flex-col hover:border-[#9C998F] transition-colors ${className}`}>
      <div className="relative h-52 rounded-[2px] bg-[#E2DFD7] border border-[#D6D3CA] overflow-hidden">{children}</div>
      <div className="p-4 sm:p-5">
        <h3 className="text-lg font-medium tracking-tight text-[#121212]">{title}</h3>
        <p className="mt-1.5 text-sm leading-relaxed text-[#4A473F]">{body}</p>
      </div>
    </Reveal>
  );
}

// ── Mock screens (illustrations, not live data) ──────────────────────────────

function CalendarMock() {
  const [ref, step] = useCycle(4, 1300, 3);
  const days = ["Mon", "Tue", "Wed"];
  const slots = ["10:00", "11:00", "12:30", "16:00"];
  const busy = new Set(["Mon-10:00", "Mon-12:30", "Tue-10:00", "Tue-16:00", "Wed-11:00", "Wed-12:30"]);
  const target = "Tue-11:00";
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex gap-4">
      <div className="flex-1 grid grid-cols-3 gap-2 content-start">
        {days.map((d) => (
          <div key={d} className="space-y-1.5">
            <p className="text-[10px] font-mono uppercase tracking-wider text-[#6B675E]">{d}</p>
            {slots.map((s) => {
              const id = `${d}-${s}`;
              const isBusy = busy.has(id);
              const isTarget = id === target;
              const offered = !isBusy && step >= 1;
              const booked = isTarget && step >= 2;
              return (
                <motion.div
                  key={id}
                  animate={{ scale: isTarget && step === 1 ? 1.04 : 1 }}
                  className={`h-7 rounded-[2px] text-[11px] font-mono flex items-center justify-center border transition-colors duration-300 ${
                    booked ? "bg-[#10B981] border-[#059669] text-white" : isBusy ? "bg-[#D6D3CA]/70 border-transparent text-[#9C998F] line-through" : offered ? "bg-white border-[#34D399] text-[#065F46]" : "bg-white/60 border-[#D6D3CA] text-[#6B675E]"
                  }`}
                >
                  {booked ? "Booked" : s}
                </motion.div>
              );
            })}
          </div>
        ))}
      </div>
      <div className="hidden sm:flex w-44 flex-col justify-end gap-2">
        <AnimatePresence>
          {step >= 1 && (
            <motion.div key="offer" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-[2px] bg-white border border-[#D6D3CA] p-2.5 text-[11.5px] leading-snug text-[#262523] shadow-sm">
              "Tuesday 11:00 or 12:30 are free."
            </motion.div>
          )}
          {step >= 3 && (
            <motion.div key="cal" initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="rounded-[2px] bg-[#0B0C0A] text-white p-2.5 text-[11px] flex items-center gap-2 shadow-sm">
              <CheckCheck className="w-3.5 h-3.5 text-[#34D399]" /> Added to Google Calendar
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function CodMock() {
  const [ref, step] = useCycle(3, 1600, 2);
  const status = ["Calling customer…", "Address confirmed", "Order confirmed"][step];
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex items-center justify-center">
      <div className="w-full max-w-[260px] rounded-[2px] bg-white border border-[#D6D3CA] shadow-sm p-4">
        <div className="flex items-center justify-between">
          <span className="text-[11px] font-mono text-[#6B675E]">ORDER #4821</span>
          <span className="text-[11px] font-mono text-[#6B675E]">COD</span>
        </div>
        <p className="mt-2 text-sm font-medium text-[#121212]">Cotton kurta set · ₹1,499</p>
        <p className="text-xs text-[#6B675E]">Deliver to Andheri East, Mumbai</p>
        <div className="mt-3 h-1 rounded-full bg-[#E5E3DC] overflow-hidden">
          <motion.div className="h-full bg-[#10B981]" animate={{ width: `${((step + 1) / 3) * 100}%` }} transition={{ duration: 0.6 }} />
        </div>
        <AnimatePresence mode="wait">
          <motion.p
            key={status}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -6 }}
            className={`mt-3 text-xs font-medium flex items-center gap-1.5 ${step === 2 ? "text-[#047857]" : "text-[#4A473F]"}`}
          >
            {step === 2 ? <PackageCheck className="w-3.5 h-3.5" /> : <Phone className="w-3.5 h-3.5" />} {status}
          </motion.p>
        </AnimatePresence>
      </div>
    </div>
  );
}

function Bars({ active, color, n = 22, seed = 0 }: { active: boolean; color: string; n?: number; seed?: number }) {
  return (
    <div className="flex items-center gap-[3px] h-9 flex-1">
      {Array.from({ length: n }, (_, k) => (
        <motion.span
          key={k}
          className="flex-1 rounded-full"
          style={{ backgroundColor: color, originY: 0.5 }}
          animate={active ? { height: ["20%", `${40 + ((k * 37 + seed) % 60)}%`, "25%"] } : { height: "10%" }}
          transition={active ? { duration: 0.7 + ((k + seed) % 5) * 0.12, repeat: Infinity, ease: "easeInOut" } : { duration: 0.3 }}
        />
      ))}
    </div>
  );
}

function InterruptMock() {
  const [ref, step] = useCycle(3, 1500, 2);
  const agentTalking = step === 0;
  const callerTalking = step >= 1;
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex flex-col justify-center gap-4">
      <div className="flex items-center gap-3">
        <span className="w-14 text-[10px] font-mono uppercase tracking-wider text-[#6B675E]">Agent</span>
        <Bars active={agentTalking} color="#121212" seed={3} />
      </div>
      <div className="flex items-center gap-3">
        <span className="w-14 text-[10px] font-mono uppercase tracking-wider text-[#6B675E]">Caller</span>
        <Bars active={callerTalking} color="#10B981" seed={11} />
      </div>
      <AnimatePresence mode="wait">
        <motion.p
          key={step >= 1 ? "cut" : "talk"}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          className="text-xs font-medium text-[#262523] text-center"
        >
          {step >= 1 ? "Caller cut in. The agent stopped and listened." : "Agent explaining the return policy…"}
        </motion.p>
      </AnimatePresence>
    </div>
  );
}

function DocsMock() {
  const [ref, step] = useCycle(3, 1700, 2);
  return (
    <div ref={ref} className="absolute inset-0 p-5 grid grid-cols-5 gap-4 items-center">
      <div className="col-span-2 rounded-[2px] bg-white border border-[#D6D3CA] p-3 shadow-sm">
        <p className="text-[11px] font-mono text-[#121212] flex items-center gap-1.5"><FileText className="w-3.5 h-3.5" /> price-list.pdf</p>
        <div className="mt-3 space-y-1.5">
          {[90, 70, 80, 55, 75].map((w, k) => (
            <div key={k} className={`h-1.5 rounded-full transition-colors duration-500 ${k === 2 && step >= 1 ? "bg-[#10B981]" : "bg-[#E5E3DC]"}`} style={{ width: `${w}%` }} />
          ))}
        </div>
      </div>
      <div className="col-span-3 space-y-2">
        <div className="ml-auto w-fit max-w-full rounded-[2px] bg-[#121212] text-white text-[12px] px-3 py-2">Teeth cleaning kitne ka hai?</div>
        <AnimatePresence>
          {step >= 2 && (
            <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="w-fit max-w-full rounded-[2px] bg-white border border-[#D6D3CA] text-[12px] px-3 py-2 text-[#262523] shadow-sm">
              Cleaning ₹800 ka hai, 30 minute lagte hain.
              <span className="mt-1 block text-[10px] font-mono text-[#047857]">From price-list.pdf</span>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </div>
  );
}

function LanguageMock() {
  const [ref, i] = useCycle(4, 1600, 0);
  const lines = [
    ["Hindi", "Aapka order kal tak pahunch jayega."],
    ["English", "Your order will reach you by tomorrow."],
    ["Tamil", "உங்கள் ஆர்டர் நாளைக்குள் வந்துவிடும்."],
    ["Hinglish", "Order kal tak deliver ho jayega, don't worry."],
  ];
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex flex-col justify-center gap-4">
      <div className="flex flex-wrap gap-1.5">
        {lines.map(([l], k) => (
          <span key={l} className={`text-[11px] font-mono rounded-full px-2.5 py-1 border transition-colors duration-300 ${k === i ? "bg-[#121212] text-white border-[#121212]" : "border-[#CBC8BE] text-[#6B675E]"}`}>{l}</span>
        ))}
      </div>
      <AnimatePresence mode="wait">
        <motion.p
          key={i}
          initial={{ opacity: 0, y: 10 }}
          animate={{ opacity: 1, y: 0 }}
          exit={{ opacity: 0, y: -10 }}
          className="text-lg leading-snug font-medium text-[#121212]"
        >
          “{lines[i][1]}”
        </motion.p>
      </AnimatePresence>
    </div>
  );
}

function WhatsAppMock() {
  const [ref, step] = useCycle(3, 1700, 2);
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex flex-col justify-center gap-2">
      <div className="w-fit max-w-[85%] rounded-[2px] bg-white border border-[#D6D3CA] text-[12px] px-3 py-2 text-[#262523] shadow-sm">Shall I send the booking details on WhatsApp?</div>
      <AnimatePresence>
        {step >= 1 && (
          <motion.div key="yes" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="ml-auto w-fit rounded-[2px] bg-[#121212] text-white text-[12px] px-3 py-2">Haan, bhej do.</motion.div>
        )}
        {step >= 2 && (
          <motion.div key="wa" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0 }} className="w-fit max-w-[90%] rounded-[2px] bg-[#DCF8C6] border border-[#B7E4A0] text-[12px] px-3 py-2 text-[#1F2B1A] shadow-sm">
            Lotus Dental: your visit is booked for Tue, 11:00 AM.
            <span className="ml-2 inline-flex items-center gap-0.5 text-[10px] text-[#3B82F6]"><CheckCheck className="w-3 h-3" /></span>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function BatchMock() {
  const [ref, step] = useCycle(5, 1100, 4);
  const done = [8, 30, 55, 78, 100][step];
  return (
    <div ref={ref} className="absolute inset-0 p-5 flex flex-col justify-center">
      <div className="flex items-center justify-between text-[11px] font-mono text-[#6B675E]">
        <span className="flex items-center gap-1.5"><Users className="w-3.5 h-3.5" /> diwali-cod-orders.csv</span>
        <span>{done}%</span>
      </div>
      <div className="mt-2 h-2 rounded-full bg-white border border-[#D6D3CA] overflow-hidden">
        <motion.div className="h-full bg-[#121212]" animate={{ width: `${done}%` }} transition={{ duration: 0.8, ease: "easeOut" }} />
      </div>
      <div className="mt-4 grid grid-cols-3 gap-2">
        {[["Connected", "#047857"], ["Retry later", "#B45309"], ["Opted out, skipped", "#6B675E"]].map(([l, c]) => (
          <div key={l} className="rounded-[2px] bg-white border border-[#D6D3CA] p-2">
            <span className="block w-1.5 h-1.5 rounded-full mb-1.5" style={{ backgroundColor: c }} />
            <span className="block text-[10.5px] leading-tight text-[#262523]">{l}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

export default function Capabilities() {
  return (
    <section className="py-14 lg:py-20 px-4 sm:px-6 lg:px-8 max-w-7xl mx-auto">
      <SectionHead
        eyebrow="What it does on a call"
        title={<>Everything a good receptionist does. <span className="text-[#8A867C]">On every call, at any hour.</span></>}
        intro="Each card shows a small example of the agent at work: illustrations of real features, not customer data."
      />
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
        <Card className="lg:col-span-2" title="Books appointments on your calendar" body="Connect Google Calendar. The agent offers free slots inside the hours and gaps you set, and books while the caller is still on the line.">
          <CalendarMock />
        </Card>
        <Card delay={0.05} title="Confirms COD orders before they ship" body="Upload the day's cash-on-delivery orders. The agent confirms each order and address, and every answer lands in Call Reports.">
          <CodMock />
        </Card>
        <Card title="Lets callers interrupt" body="People cut in mid-sentence. The agent stops talking, listens, and answers the new question.">
          <InterruptMock />
        </Card>
        <Card delay={0.05} className="lg:col-span-2" title="Answers from your own documents" body="Upload price lists, policies and FAQs as PDF, TXT, CSV, Markdown or a web page. When a question is not covered, the agent offers a call-back instead of guessing.">
          <DocsMock />
        </Card>
        <Card title="Follows the caller's language" body="English, Hindi, Bengali, Kannada, Malayalam, Gujarati and Tamil, and Hinglish too. The agent can switch when the caller does.">
          <LanguageMock />
        </Card>
        <Card delay={0.05} title="Sends WhatsApp confirmations" body="From your own WhatsApp Business number, with templates you approve. The agent asks first and sends only after a clear yes.">
          <WhatsAppMock />
        </Card>
        <Card delay={0.1} title="Calls a whole list for you" body="Upload up to 5,000 contacts per campaign. Busy and unanswered numbers are retried, and opted-out numbers are skipped.">
          <BatchMock />
        </Card>
      </div>
    </section>
  );
}
