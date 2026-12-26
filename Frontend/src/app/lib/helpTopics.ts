/**
 * "How to use this" help for the agent editors. Each "?" mark (components/common/HelpMark) opens
 * one topic here in a Claritiy dialog. Text is written for business owners, not engineers, and
 * says only what the product really does (checked against the editor, the call runtime and the
 * webhook sender when written). Keep it true: when a feature changes, change its topic.
 * Never name the telephony carriers here (white-label rule).
 */
import { showDialog, type HelpGuide } from './systemDialog';

export interface HelpTopic extends HelpGuide {
  title: string;
  /** One or two sentences: what it is and when to use it. */
  summary: string;
}

const SAVE_TIP = 'Changes are used on calls after you press Save.';

const PROMPT_TOPICS = {
  'prompt.overview': {
    title: 'How a prompt-based agent works',
    summary: 'A prompt-based agent follows one set of written instructions, the prompt. The AI reads it on every call and decides what to say, turn by turn. It suits open conversations: sales, support, enquiries, reminders.',
    steps: [
      'Choose the voice, language, call direction and industry in the toolbar above the prompt.',
      'Write the prompt in the large Agent prompt box: who the agent is, your business facts, the goal of the call and the rules. Or open Prompt Coach and let AI write or improve it.',
      'Under the prompt, choose who speaks first and, if you like, the exact greeting.',
      'Open the settings sections for extras: actions (Functions), documents (Knowledge Base), calendar booking, voice and call behaviour, data to capture after the call, webhooks.',
      'Test in the test panel: Run Test is a live voice call in your browser, Test LLM is a text chat, Test Lab plays simulated callers and grades the agent.',
      'Press Save. Real calls always use the last saved version.',
    ],
    tips: [
      'Every section has its own "?" mark with details.',
      'Copy Agent ID (top right) gives the agent\'s ID when you connect it to your own systems through the API.',
    ],
  },
  'prompt.voice': {
    title: 'Voice',
    summary: 'How your agent sounds on calls.',
    steps: [
      'Open the voice list. The voices marked ★ are the top picks for the language you chose.',
      'Press Preview to hear the selected voice.',
      'Pick the one that suits your brand, then Save.',
    ],
    tips: [
      'Choose the language first: the top picks change with it.',
      'Speaking speed and loudness are in Speech Settings.',
    ],
  },
  'prompt.language': {
    title: 'Language',
    summary: 'The language the agent speaks on calls. Choose the language most of your callers use.',
    steps: [
      'Pick the language from the list.',
      'Write your typed greeting (if any) in this same language: typed greetings are spoken exactly as written.',
      'Save, then run a test call to hear the result.',
    ],
    tips: [
      'For relaxed Hindi-English mixing, set Conversation Style to Street-smart in Intelligence & Response Style.',
    ],
  },
  'prompt.direction': {
    title: 'Call direction',
    summary: 'Tells the agent whether it makes calls, answers calls, or both. The opening and the behaviour adapt to it.',
    steps: [
      'Outbound Call: the agent calls people (follow-ups, campaigns, reminders). It introduces itself and says why it is calling.',
      'Inbound Call: the agent answers calls to your number and asks how it can help.',
      'Both Directions: one agent for both kinds of call.',
    ],
    tips: [
      'On outbound calls the agent speaks first unless you turn on "Trigger greeting after silence".',
    ],
  },
  'prompt.industry': {
    title: 'Industry sector',
    summary: 'Adds conversation skills for your sector on every call. Active listening, objection handling and closing are always included.',
    steps: [
      'Choose the sector closest to your business, or Other.',
      'Save. Nothing else is needed: the skills are added to the agent automatically.',
    ],
    tips: [
      'BFSI (banking, loans, insurance) adds strict compliance: the agent never asks for an OTP, never promises guaranteed returns, and escalates callers in debt distress.',
      'The same choice is also in Intelligence & Response Style.',
    ],
  },
  'prompt.handbook': {
    title: 'Agent Handbook',
    summary: 'Ready-made best-practice instructions you can switch on with one click. They are added to your prompt when you save.',
    steps: [
      'Open Agent Handbook.',
      'Tick the presets you want. The number on the button shows how many are on.',
      'Save the agent. You do not need to repeat these rules in your own prompt.',
    ],
  },
  'prompt.coach': {
    title: 'Prompt Coach',
    summary: 'AI that writes or improves your prompt so it is clear and complete: role, goal, tone, call steps, guardrails and when to hand over to a person.',
    steps: [
      'Press Prompt Coach.',
      'To improve your own prompt: optionally say what the agent should achieve, let the AI suggest a better version, review it, then apply it.',
      'To start fresh: choose a starter playbook, fill in your business facts, check the preview, then use it.',
      'Read the result, change anything that is not true for your business, then Save.',
    ],
    tips: [
      'Always check prices, offers and other facts before saving.',
    ],
  },
  'prompt.systemPrompt': {
    title: 'Writing the prompt',
    summary: 'The prompt is the agent\'s instructions. The AI follows it on every call, so clear and specific prompts give the best calls.',
    steps: [
      'Start with who the agent is and who it works for.',
      'Add the facts it needs: services, prices, timings, address, offers.',
      'Say the goal of the call and the steps to reach it.',
      'Add rules: what never to say, how to answer "not interested", when to offer a person.',
      'Use placeholders such as {{name}} for details that change per call. The AI fills them from the call details; if a value is unknown it leaves it out.',
    ],
    example: 'You are Priya, the booking assistant for Sharma Dental Clinic, Pune.\nGoal: book a check-up for people who enquired on our website.\nFacts: open Mon–Sat, 10 am–7 pm. Check-up ₹500, cleaning ₹1,200.\nRules: be warm and brief. Never give medical advice. If the caller wants a doctor, offer a callback.',
    tips: [
      'Put long material (price lists, FAQs, policies) in the Knowledge Base instead of the prompt.',
      'Never ask callers for OTPs, passwords or card PINs.',
      SAVE_TIP,
    ],
  },
  'prompt.welcome': {
    title: 'Welcome message & who speaks first',
    summary: 'Decides how the call opens.',
    steps: [
      '"User speaks first": the agent listens until the caller talks. Good for inbound calls. Turn on "Trigger greeting after silence" so the agent starts if the caller stays quiet for the seconds you choose.',
      '"Agent speaks first": leave the greeting box empty for a natural opening (greeting, the agent\'s name and your business, and on outbound calls why it is calling).',
      'Or type the exact words to say. You can use {{name}} and {{company}}.',
    ],
    tips: [
      'Typed words are spoken exactly as typed: write them in your callers\' language.',
      'If call recording is on, the recording notice is spoken first.',
    ],
  },
  'prompt.functions': {
    title: 'Functions (actions during a call)',
    summary: 'Functions let the agent do things during the call instead of only talking: transfer, send WhatsApp, look things up in your system, end the call.',
    steps: [
      'Use a quick-add button (WhatsApp message, Transfer to a person) or press Add Function.',
      'Choose the type: Custom API (calls your system\'s web address), End Call, Transfer to a person (phone number), Transfer to another agent, Send WhatsApp (approved template), Check Calendar or Book Calendar.',
      'Give it a short name and a clear "when to use" description. The AI decides when to use the function from this description.',
      'Fill in the type\'s details (address, number, template or agent), then Save the agent.',
    ],
    example: 'Name: check_order_status\nWhen to use: The caller asks where their order is. Ask for the order number first.',
    tips: [
      'A WhatsApp function shows "choose a template" until a template is selected; until then it is not used on calls.',
      'Calendar booking works once Google Calendar is connected (Dashboard → Integrations).',
      'The number in the section title is how many functions this agent has.',
    ],
  },
  'prompt.knowledge': {
    title: 'Knowledge Base',
    summary: 'Lets the agent answer from your own documents and web pages instead of guessing.',
    steps: [
      'Add documents or website links on the Knowledge Base page (dashboard menu).',
      'Save this agent once, then come back to this section.',
      'Tick the knowledge bases this agent should use. The number in the title shows how many are attached.',
      'Run a test call and ask a question from your documents.',
    ],
    tips: [
      'Use the test-question box on the Knowledge Base page to see which passages the agent would find.',
      'Keep documents up to date: the agent answers from what is there.',
    ],
  },
  'prompt.scheduling': {
    title: 'Scheduling & Calendar',
    summary: 'Lets the agent offer free time slots and book appointments into your Google Calendar during the call.',
    steps: [
      'Connect Google Calendar in Dashboard → Integrations. Without it the agent never offers slots.',
      'Set daily working hours, appointment length, the buffer between appointments, the minimum notice and the most bookings per day.',
      'Turn on Google Meet links if appointments are online.',
      'Write any extra rules in plain words (for example "no Fridays after 3 pm") and save the rule.',
      'Press "Try It" to see the slots a caller would be offered, then Save the agent.',
    ],
    tips: [
      'Once the calendar is connected, the agent checks availability and books by itself within these rules: no extra function is needed.',
    ],
  },
  'prompt.intelligence': {
    title: 'Intelligence & Response Style',
    summary: 'How long the agent\'s answers are, how it sounds, and how much it thinks before answering.',
    steps: [
      'Response Style: Concise (short replies), Balanced (2–3 sentences) or Consultative (3–4 structured sentences).',
      'Conversation Style: Auto (matches each caller), Professional, Friendly, Street-smart (desi, easy Hinglish), Empathetic or Energetic sales.',
      'Speed vs. Smartness: Fast Mode answers with the least delay; Smart Mode takes a little longer to handle objections in depth.',
      'Industry layer: choose your sector to add its conversation skills and rules.',
    ],
    tips: ['Concise + Fast Mode feels the most natural on phone calls.', SAVE_TIP],
  },
  'prompt.speech': {
    title: 'Speech Settings',
    summary: 'How the agent speaks and how quickly it replies.',
    steps: [
      'Speech Speed: asks the voice to speak slower or faster (guidance, not an exact rate).',
      'Responsiveness (silence window): how long the agent waits after the caller stops before replying. Lower is faster but may cut in on slow speakers; higher is more patient.',
      'Interruption Sensitivity: Normal ignores background noise (recommended); High stops at any sound and suits quiet rooms only.',
      'Natural Backchanneling: small sounds such as "mm-hmm" while the caller talks.',
      'Playback Volume: preview loudness here; on calls it guides the voice to sound softer or more projected.',
    ],
    tips: [SAVE_TIP],
  },
  'prompt.transcription': {
    title: 'Realtime Transcription Settings',
    summary: 'Helps the agent catch names and words it might mishear.',
    steps: [
      'In Boosted Keywords, type your brand, product, place and people names, separated by commas.',
      'Save, then test by saying those words on a test call.',
    ],
    example: 'Claritiy, Sharma Dental, Kharadi, Invisalign',
    tips: ['This is guidance to the AI, not a hard speech-recognition setting.'],
  },
  'prompt.callSettings': {
    title: 'Call Settings',
    summary: 'How calls end, how long they may run, recording, and opt-out words.',
    steps: [
      'AI End Call Tool: lets the agent hang up politely when the conversation is done.',
      'Auto-Hangup on Goodbye: the line is cut right after the agent\'s farewell.',
      'Closing Farewell Message: the last words before the call ends.',
      'Call recording: callers first hear that the call is recorded. Recordings are kept 90 days and play only in your dashboard. A custom notice must mention recording.',
      'Max Call Duration and End Call on Silence protect your minutes from very long or silent calls.',
      'Opt-Out / DNC Keywords: words such as "stop calling" make the agent acknowledge politely and end the call.',
    ],
    tips: ['Answering machine detection is coming soon.', SAVE_TIP],
  },
  'prompt.postCall': {
    title: 'Post-Call Data Extraction',
    summary: 'After each call, AI writes a summary and picks out the details you ask for, such as the appointment date or whether the person is interested.',
    steps: [
      'Write Call Summary Instructions: what the summary should cover.',
      'Add a field for each detail you want: a name, a type (text, number, true/false, or a list of choices) and a description of how to find it in the conversation.',
      'Save. The values appear with each call in your call records and in the call_analyzed webhook.',
    ],
    example: 'Field: interested · Type: true/false\nDescription: true if the caller agreed to a demo or asked for prices.',
    tips: ['The number in the section title is how many fields you have.'],
  },
  'prompt.security': {
    title: 'Security & Fallback Settings',
    summary: 'Keeps personal data out of saved transcripts.',
    steps: [
      'Tick what to hide: phone numbers, email addresses, Aadhaar, PAN, card numbers.',
      'Save. These are replaced with [REDACTED …] before the transcript is stored, so call history, reports, exports and data extraction never contain them.',
    ],
    tips: [
      'The AI still hears the caller normally during the call.',
      'If the voice AI connection drops mid-call, it reconnects automatically. No setup is needed.',
    ],
  },
  'prompt.webhooks': {
    title: 'Webhook Settings',
    summary: 'Sends call events to your own system, for example n8n, Zapier, Make or your CRM.',
    steps: [
      'Paste your receiving web address (a public address; https is recommended).',
      'Choose the events: call_started, call_ended, call_analyzed (summary, extracted data and transcript) and transcript_updated (lines as the call goes on).',
      'Press Generate Secret and keep it in your system. Each delivery is signed with HMAC-SHA256 in the X-Claritiy-Signature header so you can check it came from Claritiy.',
      'Add custom headers if your system needs them (for example an API key), then Save.',
    ],
    tips: [
      'Your system should answer within 8 seconds. Failed deliveries are retried up to 3 times.',
      'X-Claritiy-Timestamp and X-Claritiy-Signature-V2 (timestamp + body) let you reject replayed messages.',
      'Addresses inside private networks are refused for security.',
    ],
  },
  'prompt.mcp': {
    title: 'MCPs (connected tool servers)',
    summary: 'Connect a Model Context Protocol server, such as an n8n MCP Server Trigger or Zapier MCP, and the agent can use its tools live on calls.',
    steps: [
      'Press Add MCP Server Endpoint and give the server a name.',
      'Paste the server address and choose the connection type (HTTP or Server-Sent Events) as your MCP provider shows it.',
      'Add the access token if the server needs one, then Save.',
      'Describe in your prompt when the agent should use these tools.',
    ],
    tips: [
      'MCP needs an active paid plan.',
      'Only connect servers you trust: the agent can run any tool they offer.',
      'The number in the section title is how many servers are connected.',
    ],
  },
  'prompt.testAudio': {
    title: 'Run Test (voice call in your browser)',
    summary: 'Talk to your agent through your microphone, exactly as a caller would.',
    steps: [
      'Press Run Test and allow microphone access.',
      'Speak as your customer would. The live transcript appears below.',
      'Press "Test End Call (Say Goodbye)" to check the goodbye and hang-up, or End Test Call to stop.',
    ],
    tips: [
      'On the free plan you get 30 free test minutes, shared by Run Test and test calls on a number you connect. After that, Run Test needs a plan, calling minutes, or your own Gemini API key in Settings.',
      'Use headphones to avoid echo. Leaving the editor ends the test.',
    ],
  },
  'prompt.testLlm': {
    title: 'Test LLM (text chat)',
    summary: 'A quick text chat with your agent, using the prompt as it is on screen right now, even before you save.',
    steps: [
      'Type what a caller might say and press Enter.',
      'Read the reply, change the prompt, and try again.',
    ],
    tips: ['Text only: it does not test voice, timing or functions. Use Run Test for that.'],
  },
  'prompt.testLab': {
    title: 'Test Lab (simulated callers)',
    summary: 'AI plays different callers against your saved agent and grades each conversation: objection handling, accuracy, compliance (honouring "stop calling", saying it is an AI), next step and tone.',
    steps: [
      'Save the agent first: Test Lab tests the last saved version.',
      'Choose the kinds of caller to test (hesitant, price-sensitive, upset, busy …).',
      'Press Run Test Lab and read each score and transcript.',
      'Fix the prompt where it lost points, save, and run again.',
    ],
    tips: ['Uses AI credits, not your calling minutes.', 'Earlier runs are listed under Previous runs.'],
  },
} satisfies Record<string, HelpTopic>;

const FLOW_TOPICS = {
  'flow.overview': {
    title: 'How a conversational (flow) agent works',
    summary: 'You draw the call as steps joined by arrows. The agent follows the steps in order and branches where you tell it. Use it when every call must follow the same path, for example qualification, booking or verification.',
    steps: [
      'Click a step type in the left list to add it to the canvas.',
      'Join the steps: drag from the dot on one step to the next step. The arrows set the order.',
      'Click a step to edit it under Node Settings on the right.',
      'Open Global Settings for things that apply to the whole call: language, voice, global prompt, flexibility, knowledge base and speech.',
      'Press Test to talk to the flow, then Save (stay here) or Publish (save and go back to your agents).',
    ],
    tips: [
      'To remove an arrow, click it and press Delete or Backspace. To remove a step, select it and use the bin icon in Node Settings.',
      'Steps marked "Soon" cannot be used on live calls yet.',
      'The canvas works best on a desktop screen.',
      '"After the call" (Growth plan and above) holds the follow-ups that run by themselves after every call of this agent: WhatsApp, email, payment links, Google Sheets, call backs and notes to your team. Up to 5 agents per account can have them switched on.',
      'AI assistant (Enterprise plan): write what you want in plain words and it changes the call flow or the follow-ups, using this agent\'s knowledge base. Each change shows with a green outline and can be undone; nothing is saved until you press Save. Up to 25 messages a day; the panel shows how many are left.',
    ],
  },
  'flow.direction': PROMPT_TOPICS['prompt.direction'],
  'flow.test': {
    title: 'Test the flow',
    summary: 'A live voice call in your browser with the flow as it is now. The flow is saved first.',
    steps: [
      'Press Test and allow microphone access.',
      'Speak as a caller would and check the agent follows your steps and branches.',
      'End the test, adjust steps, and test again.',
    ],
    tips: ['Testing needs an active plan, calling minutes, or your own Gemini API key in Settings.'],
  },
  'flow.save': {
    title: 'Save and Publish',
    summary: 'Both store the flow so real calls use it. Save keeps you in the editor; Publish saves and takes you back to your agents.',
    steps: [
      'Press Save while you work. "Saved ✓" confirms it.',
      'Press Publish when you are done.',
      'If a step is incomplete, a red bar says which one and what to fill in.',
    ],
    tips: [
      'Checked before saving: a Call Transfer needs a valid number, an Agent Transfer needs a target agent, a Collect Input step needs a question, and every Logic Split branch needs a "when the caller…" description.',
    ],
  },
  'flow.palette': {
    title: 'Steps you can add',
    summary: 'Each step is one moment of the call. Click a type to add it to the canvas.',
    steps: [
      'Conversation: the agent says something.',
      'Collect Input: the agent asks a question and remembers the answer.',
      'Logic Split: goes different ways depending on what the caller says.',
      'Call Transfer / Agent Transfer: hands the caller to a person or to another agent.',
      'Check Calendar Availability, WhatsApp Message, Function (your system), Extract Variable, Ending, Note.',
    ],
    tips: [
      'Select any step and press its "?" in Node Settings for details.',
      'Subagent, Press Digit, Code and MCP are marked "Soon" and cannot be added yet.',
      'The Subflows tab is for reusable groups of steps; none can be created yet.',
    ],
  },
  'flow.voiceLanguage': {
    title: 'Language & voice',
    summary: 'The language the agent speaks and the voice it uses, for the whole call.',
    steps: [
      'Choose your callers\' language.',
      'Choose a voice, then Test to hear it.',
      'Write the words inside your steps in that same language.',
    ],
  },
  'flow.handbook': PROMPT_TOPICS['prompt.handbook'],
  'flow.globalPrompt': {
    title: 'Global prompt',
    summary: 'Instructions that apply at every step: who the agent is, your business facts, tone and rules. The words for each moment go inside the steps.',
    steps: [
      'Say who the agent is and which business it represents.',
      'Add facts it may need at any point: timings, prices, address.',
      'Add rules: tone, what never to say, how to handle "not interested".',
    ],
    example: 'You are Arjun from GreenLeaf Solar, Jaipur. Be polite and brief. Never promise subsidy amounts; say our engineer will confirm.',
  },
  'flow.flexibility': {
    title: 'Transition flexibility',
    summary: 'How strictly the agent keeps to your steps.',
    steps: [
      'Flex Mode: the flow is a guide. If the caller answers a later question early, the agent skips ahead instead of asking again, and handles off-script questions before steering back.',
      'Rigid Mode: the agent goes through every step in order and branches only as you defined.',
    ],
    tips: ['Use Rigid for verification or compliance scripts; Flex for natural sales and support calls.'],
  },
  'flow.knowledge': {
    title: 'Knowledge Base',
    summary: 'Lets the agent answer questions from your documents and web pages at any step.',
    steps: [
      'Add documents or links on the Knowledge Base page (dashboard menu).',
      'Tick the ones this agent should use. A new flow is saved first, automatically.',
      'Test by asking a question from your documents.',
    ],
  },
  'flow.speech': {
    title: 'Speech Settings',
    summary: 'How the agent speaks and how quickly it replies.',
    steps: [
      'Speech Rate: asks the voice to speak slower or faster.',
      'Responsiveness (pause window): how long the agent waits after the caller stops before replying. Lower is faster; higher is more patient.',
      'Backchanneling: small sounds such as "mm-hmm" while the caller talks.',
    ],
  },
  'flow.transcription': PROMPT_TOPICS['prompt.transcription'],

  // ── One topic per step type (Node Settings) ──
  'flow.node.start': {
    title: 'Welcome step',
    summary: 'The first thing the agent says when the call connects.',
    steps: [
      'Type the opening words in Speech Text.',
      'Join it to the next step with an arrow.',
    ],
    example: 'Hello! This is Riya from Sunrise Realty. Is this a good time to talk for two minutes?',
  },
  'flow.node.conversation': {
    title: 'Conversation step',
    summary: 'The agent says something, then moves to the next step.',
    steps: [
      'Give it a clear Step Label (for your team; callers never hear it).',
      'Type what the agent should say in Speech Text.',
      'Join it to the next step.',
    ],
  },
  'flow.node.askQuestion': {
    title: 'Collect Input step',
    summary: 'The agent asks a question, listens, and remembers the answer.',
    steps: [
      'Type the question (required).',
      'Give the answer a variable name, such as preferred_date. Later steps can refer to it.',
      'Join it to the next step, or to a Logic Split to branch on the answer.',
    ],
    example: 'Question: Which day suits you for the site visit?\nVariable: visit_day',
  },
  'flow.node.logicSplit': {
    title: 'Logic Split step',
    summary: 'Sends the call down different paths depending on what the caller says.',
    steps: [
      'Draw an arrow from this step to each possible next step.',
      'Select this step: a box appears for each arrow. Describe when to take it ("wants to book", "not interested").',
      'Optionally name the variable the decision is based on.',
    ],
    tips: ['Every branch needs a description, or the flow will not save.'],
  },
  'flow.node.checkCalendar': {
    title: 'Check Calendar Availability step',
    summary: 'The agent looks up free slots in your Google Calendar and offers them to the caller.',
    steps: [
      'Connect Google Calendar in Dashboard → Integrations.',
      'Optionally add instructions, for example "offer mornings first".',
      'Join it to the next step.',
    ],
    tips: ['Without a connected calendar the agent offers a callback instead of slots.'],
  },
  'flow.node.function': {
    title: 'Function step',
    summary: 'Calls your own system during the call, for example to look up an order or create a lead.',
    steps: [
      'Give the function a name in lowercase with underscores, such as create_lead.',
      'Paste your web address. It must be public; private-network addresses are refused.',
      'Join it to the step that follows the result.',
    ],
  },
  'flow.node.transferCall': {
    title: 'Call Transfer step',
    summary: 'Connects the caller to a person on your team.',
    steps: [
      'Enter the phone number to transfer to.',
      'Optionally type what to say if nobody answers.',
      'Describe when to transfer, for example "the caller asks for a person".',
    ],
    tips: ['Without a number this step is skipped and the agent takes a callback request instead.'],
  },
  'flow.node.agentTransfer': {
    title: 'Agent Transfer step',
    summary: 'Hands the call to another of your agents, for example a billing specialist.',
    steps: [
      'Choose the agent to hand over to (required).',
      'Describe when to hand over.',
    ],
    tips: ['The agent tells the caller it is connecting them and passes on a short summary.'],
  },
  'flow.node.whatsapp': {
    title: 'WhatsApp Message step',
    summary: 'Sends an approved WhatsApp template to the caller during the call, only after they agree.',
    steps: [
      'Choose the approved template and its language, and fill in its variables.',
      'Describe when to offer it, for example after a booking.',
    ],
    tips: [
      'The agent always asks for consent first and sends only after a clear yes.',
      'Without a template the agent offers to repeat the details on the call instead.',
      'WhatsApp is connected in Dashboard → Integrations.',
    ],
  },
  'flow.node.extractVariable': {
    title: 'Extract Variable step',
    summary: 'Picks a detail out of what the caller said and stores it under a name, without asking a new question.',
    steps: [
      'Type the variable name, for example customer_city.',
      'Place the step after the moment the caller gives that detail.',
    ],
  },
  'flow.node.ending': {
    title: 'Ending step',
    summary: 'The agent says goodbye and ends the call.',
    steps: [
      'Type the goodbye words.',
      'Every path of your flow should finish at an Ending step.',
    ],
  },
  'flow.node.note': {
    title: 'Note',
    summary: 'A sticky note for your team. The agent ignores notes.',
    steps: ['Type the note. Use it to explain parts of the flow to colleagues.'],
  },
  'flow.node.comingSoon': {
    title: 'Coming soon',
    summary: 'This step type is not available on live calls yet, so the flow cannot be saved while it is on the canvas.',
    steps: ['Delete this step, or replace it with an available step type.'],
  },
} satisfies Record<string, HelpTopic>;

const NUMBER_TOPICS = {
  'numbers.connect': {
    title: 'Connecting your phone number',
    summary: 'Your phone number lives on your own carrier account. You connect that account once, then choose which of its numbers your AI agents answer and call from.',
    steps: [
      'Open an account with the carrier, finish its online KYC and add balance.',
      'Rent a +91 number with voice turned on in the carrier console.',
      'Copy the Auth ID and Auth Token from the carrier console and paste them here. Claritiy checks them with the carrier before saving.',
      'Press Refresh to see the numbers on your account, pick the agent, then press Use this number.',
      'Place a test call from the Call button in the numbers list.',
    ],
    tips: [
      'The carrier bills you directly for the number and call charges; Claritiy bills only your AI minutes.',
      'Safest: create a sub-account in the carrier console and connect that, so Claritiy only sees that sub-account.',
      'If you change the token at the carrier, paste the new one here with Update token, or calls pause.',
      'Stop using or Disconnect never gives your number back to the carrier: it stays yours.',
    ],
  },
} satisfies Record<string, HelpTopic>;

export const HELP_TOPICS = { ...PROMPT_TOPICS, ...FLOW_TOPICS, ...NUMBER_TOPICS };
export type HelpTopicId = keyof typeof HELP_TOPICS;

/** Help topic for the step type selected on the flow canvas. */
export function flowNodeHelpTopic(nodeType: string | undefined): HelpTopicId {
  switch (nodeType) {
    case 'start': return 'flow.node.start';
    case 'conversation': case 'sayMessage': return 'flow.node.conversation';
    case 'askQuestion': case 'collectInput': return 'flow.node.askQuestion';
    case 'logicSplit': case 'conditionBranch': return 'flow.node.logicSplit';
    case 'checkCalendar': return 'flow.node.checkCalendar';
    case 'function': case 'callTool': return 'flow.node.function';
    case 'transferCall': return 'flow.node.transferCall';
    case 'agentTransfer': return 'flow.node.agentTransfer';
    case 'whatsapp': return 'flow.node.whatsapp';
    case 'extractVariable': return 'flow.node.extractVariable';
    case 'ending': case 'endCall': return 'flow.node.ending';
    case 'note': return 'flow.node.note';
    default: return 'flow.node.comingSoon';
  }
}

/** Opens the help dialog for a topic. One help dialog at a time. */
export function showHelp(id: HelpTopicId): Promise<string | null> {
  const topic: HelpTopic = HELP_TOPICS[id];
  return showDialog({
    tone: 'help',
    title: topic.title,
    message: topic.summary,
    guide: { steps: topic.steps, tips: topic.tips, example: topic.example },
    dedupeKey: 'help-dialog',
    testId: `help-dialog-${id}`,
    actions: [{ label: 'Got it', value: 'ok', kind: 'primary' }],
  });
}
