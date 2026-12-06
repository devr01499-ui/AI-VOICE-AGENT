/**
 * The agent's conversation style, picked in the editor (Intelligence & Response Style) and saved as
 * agentConfig.conversationStyle. Display only: what each style does on a call is decided by the
 * server (server/src/utils/conversationStyle.ts), which accepts only these ids.
 */
export type ConversationStyleId = 'auto' | 'professional' | 'friendly' | 'street_smart' | 'empathetic' | 'energetic_sales';

export const CONVERSATION_STYLE_OPTIONS: ReadonlyArray<{ id: ConversationStyleId; label: string; summary: string }> = [
  { id: 'auto', label: 'Auto', summary: 'Matches each caller, formal or casual' },
  { id: 'professional', label: 'Professional', summary: 'Polished, courteous, no slang' },
  { id: 'friendly', label: 'Friendly', summary: 'Warm, upbeat, casual' },
  { id: 'street_smart', label: 'Street-smart', summary: 'Desi, direct, easy Hinglish' },
  { id: 'empathetic', label: 'Empathetic', summary: 'Calm, patient, reassuring' },
  { id: 'energetic_sales', label: 'Energetic sales', summary: 'Confident, benefit-led, next step' },
];

export function normalizeConversationStyle(value: unknown): ConversationStyleId {
  return CONVERSATION_STYLE_OPTIONS.some((s) => s.id === value) ? (value as ConversationStyleId) : 'auto';
}
