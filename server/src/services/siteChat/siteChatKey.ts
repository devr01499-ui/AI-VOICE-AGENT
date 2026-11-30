/**
 * The Gemini key that pays for the website chatbot (text, voice and its search embeddings).
 * Set WEBSITE_CHAT_GEMINI_API_KEY to a key created in the Google account that should be billed for
 * the chatbot; without it the platform key (GEMINI_API_KEY / GOOGLE_API_KEY) is used.
 */
export function siteChatApiKey(): string {
  return (process.env.WEBSITE_CHAT_GEMINI_API_KEY || process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY || '').trim();
}
