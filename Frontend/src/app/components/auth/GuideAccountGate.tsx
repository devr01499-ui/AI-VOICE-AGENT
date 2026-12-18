import { BookOpen } from 'lucide-react';
import AuthGateway from './AuthGateway';

/**
 * /guide for signed-out visitors (owner request 2026-12-18: the Product Guide is for account holders
 * only). Shows the sign-in card with a short reason; the guide itself (pages/Guide.tsx and its
 * content) is never loaded until the visitor is signed in. After an email sign-in the page simply
 * re-renders as the guide; after Google it returns here via lib/signInIntent.ts.
 */
export default function GuideAccountGate() {
  return (
    <div data-testid="guide-account-gate">
      <AuthGateway
        onSuccess={() => { /* the session change re-renders /guide as the guide */ }}
        notice={
          <div className="rounded-2xl border border-[#D1FAE5] bg-[#F0FDF4] px-4 py-3 flex items-start gap-3 text-left">
            <BookOpen className="w-5 h-5 text-[#059669] flex-shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0">
              <h1 className="text-sm font-bold text-[#0F172A]">The Product Guide is for account holders</h1>
              <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                Sign in, or create a free account, to read the step-by-step guide to every dashboard screen. An account is free; you pay only when you buy a minute plan.
              </p>
            </div>
          </div>
        }
      />
    </div>
  );
}
