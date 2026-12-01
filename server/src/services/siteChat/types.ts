/** One passage of website knowledge (generated from the public site's own content files). */
export interface SiteKnowledgeChunk {
  id: string;
  title: string;
  /** Page on the website where this is written (null for answers the owner added in the console). */
  url: string | null;
  text: string;
}

/** Owner settings for the website chatbot (admin console → AI Usage → Website chatbot). */
export interface SiteChatSettings {
  enabled: boolean;
  voiceEnabled: boolean;
  /** Text messages one visitor may send per hour. */
  textPerVisitorPerHour: number;
  /** Text messages all visitors together may send per day (IST). */
  textPerDay: number;
  /** Longest voice conversation, seconds. */
  voiceMaxSeconds: number;
  /** Voice conversations one visitor may start per day. */
  voicePerVisitorPerDay: number;
  /** Voice minutes all visitors together may use per day (IST). */
  voiceMinutesPerDay: number;
  /** Voice conversations at the same time (protects the voice server and the Gemini key). */
  maxConcurrentVoice: number;
  /** Voice of the website assistant (one of SITE_CHAT_VOICES). */
  voiceName: string;
  /** Extra answers the owner adds (question + answer), used like website passages. */
  extraKnowledge: Array<{ q: string; a: string }>;
}
