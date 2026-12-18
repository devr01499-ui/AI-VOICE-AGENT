import React, { useState, useEffect, useRef } from 'react';
import { supabase } from '../../lib/supabaseClient';
import { apiClient } from '../../api';
import { initialAuthRedirect } from '../../lib/authRedirect';
import { usePlatformState, AUTH_NOTICE_KEY } from '../../lib/plans';
import { isValidEmailFormat, passwordPolicyError, suggestEmailCorrection } from '../../lib/phone';
import { SmoothSelect } from './SignupFields';
import { rememberGoogleContinueConsent, takeGoogleContinueConsent, rememberGuideReturn, takeGuideReturn } from '../../lib/signInIntent';

// Every-country phone rules are loaded only when the sign-up form is used (first-load budget).
type PhoneIntlModule = typeof import('../../lib/phoneIntl');
const loadPhoneIntl = () => import('../../lib/phoneIntl');
const CountryPhoneInput = React.lazy(() => import('./CountryPhoneInput'));
import { motion, AnimatePresence } from 'motion/react';
import {
  Mail, Lock, ShieldAlert, LogIn, UserPlus, Eye, EyeOff,
  Mic, Radio, Cpu, Globe, Shield, Phone, Zap, Check, CheckCircle2, AlertCircle, X, ExternalLink, RefreshCw, ShieldCheck,
} from 'lucide-react';

// ── Animated AI Voice Visualizer (replaces Lottie) ──────────────────────────
function AIVoiceVisualizer() {
  const [bars, setBars] = useState(Array.from({ length: 28 }, () => 0.3));
  const animRef = useRef<number | null>(null);

  useEffect(() => {
    let t = 0;
    const animate = () => {
      t += 0.06;
      setBars(prev => prev.map((_, i) => {
        const sine = Math.sin(t + i * 0.35) * 0.5 + 0.5;
        const noise = Math.sin(t * 2.1 + i * 0.8) * 0.25;
        return Math.max(0.08, Math.min(1, sine + noise));
      }));
      animRef.current = requestAnimationFrame(animate);
    };
    animRef.current = requestAnimationFrame(animate);
    return () => { if (animRef.current) cancelAnimationFrame(animRef.current); };
  }, []);

  return (
    <div className="flex items-center justify-center gap-[3px] h-16">
      {bars.map((h, i) => (
        <div
          key={i}
          className="rounded-full transition-all"
          style={{
            width: '3px',
            height: `${h * 64}px`,
            background: i % 3 === 0
              ? 'linear-gradient(180deg, #34D399, #059669)'
              : i % 3 === 1
              ? 'rgba(255,255,255,0.4)'
              : 'linear-gradient(180deg, #EA580C, #D97706)',
            opacity: 0.7 + h * 0.3,
          }}
        />
      ))}
    </div>
  );
}

// ── Orbiting feature pill ────────────────────────────────────────────────────
function FeaturePill({ icon: Icon, label, angle, radius = 160 }: {
  icon: React.ElementType; label: string; angle: number; radius?: number;
}) {
  const x = Math.cos((angle * Math.PI) / 180) * radius;
  const y = Math.sin((angle * Math.PI) / 180) * radius;

  return (
    <motion.div
      className="absolute flex items-center gap-1.5 bg-white/10 backdrop-blur-md border border-white/20 rounded-full px-3 py-1.5"
      style={{ left: `calc(50% + ${x}px)`, top: `calc(50% + ${y}px)`, transform: 'translate(-50%, -50%)' }}
      initial={{ opacity: 0, scale: 0.7 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ delay: angle / 360 + 0.5, duration: 0.5 }}
    >
      <Icon className="w-3 h-3 text-[#34D399]" />
      <span className="text-[10px] font-bold text-white/90 whitespace-nowrap font-mono">{label}</span>
    </motion.div>
  );
}

// ── Pulsing core sphere ──────────────────────────────────────────────────────
function PulsingCore() {
  return (
    <div className="relative w-24 h-24 mx-auto flex items-center justify-center">
      {[1, 1.5, 2, 2.5].map((scale, i) => (
        <motion.div
          key={i}
          className="absolute inset-0 rounded-full"
          style={{ border: `1px solid rgba(52,211,153,${0.4 - i * 0.08})` }}
          animate={{ scale: [1, scale, 1], opacity: [0.6, 0.2, 0.6] }}
          transition={{ duration: 2 + i * 0.5, repeat: Infinity, ease: 'easeInOut', delay: i * 0.4 }}
        />
      ))}
      <div
        className="w-16 h-16 rounded-full flex items-center justify-center shadow-[0_0_32px_rgba(5,150,105,0.6)]"
        style={{ background: 'linear-gradient(135deg, #059669, #34D399)' }}
      >
        <Mic className="w-7 h-7 text-white" />
      </div>
    </div>
  );
}

// ── Social proof ticker ──────────────────────────────────────────────────────
const FEATURES = [
  'Sub-Second AI Response',
  'Enterprise Grade Security',
  '7 Languages Supported',
  'Aadhaar Act Compliant',
  'Real-Time Transcription',
  'Inbound + Outbound Voice',
];

// ── Left panel — the AI showcase ─────────────────────────────────────────────
function LeftPanel() {
  const [ticker, setTicker] = useState(0);

  useEffect(() => {
    const t = setInterval(() => setTicker(v => (v + 1) % FEATURES.length), 2500);
    return () => clearInterval(t);
  }, []);

  const pills = [
    { icon: Zap, label: 'Sub-Second Latency', angle: -70 },
    { icon: Globe, label: '7 Languages', angle: -10 },
    { icon: Shield, label: '256-Bit TLS', angle: 50 },
    { icon: Phone, label: 'Inbound + Outbound', angle: 115 },
    { icon: Cpu, label: 'Native Multimodal', angle: 175 },
    { icon: Radio, label: 'Real-Time ASR/TTS', angle: 235 },
  ];

  return (
    <div
      className="hidden lg:flex flex-col justify-between relative overflow-hidden w-[55%] p-10 text-white"
      style={{ background: 'linear-gradient(145deg, #0D2B20 0%, #1B4332 45%, #0A3622 100%)' }}
    >
      {/* Dot grid texture */}
      <div
        className="absolute inset-0 opacity-10"
        style={{
          backgroundImage: 'radial-gradient(circle, rgba(255,255,255,0.8) 1px, transparent 1px)',
          backgroundSize: '24px 24px',
        }}
      />
      {/* Glow blobs */}
      <div className="absolute top-0 right-0 w-64 h-64 opacity-20 rounded-full"
        style={{ background: 'radial-gradient(circle, #34D399, transparent)' }} />
      <div className="absolute bottom-0 left-0 w-48 h-48 opacity-15 rounded-full"
        style={{ background: 'radial-gradient(circle, #EA580C, transparent)' }} />

      {/* Top: Brand */}
      <div className="relative z-10">
        <div className="flex items-center gap-3 mb-3">
          <img src="/logo-sm.webp" width={162} height={108} alt="Claritiy Voice" className="h-9 w-auto object-contain" />
          <span className="text-xl font-extrabold tracking-tight">
            Claritiy<span className="text-[#34D399]">Voice</span>
          </span>
        </div>
        <p className="text-xs text-white/50 font-mono uppercase tracking-widest">
          Enterprise AI Voice Platform
        </p>
      </div>

      {/* Middle: Animated visualizer + orbiting pills */}
      <div className="relative z-10 flex-1 flex flex-col items-center justify-center py-8">
        {/* Orbit ring */}
        <div className="relative w-80 h-80 flex items-center justify-center">
          {/* Outer dashed orbit rings */}
          <motion.div
            className="absolute w-72 h-72 rounded-full border border-white/10 border-dashed"
            animate={{ rotate: 360 }}
            transition={{ duration: 30, repeat: Infinity, ease: 'linear' }}
          />
          <motion.div
            className="absolute w-52 h-52 rounded-full border border-[#34D399]/20 border-dashed"
            animate={{ rotate: -360 }}
            transition={{ duration: 20, repeat: Infinity, ease: 'linear' }}
          />

          {/* Feature pills orbiting */}
          {pills.map((p, i) => (
            <FeaturePill key={i} {...p} radius={148} />
          ))}

          {/* Center: pulsing sphere + waveform */}
          <div className="flex flex-col items-center gap-4 z-10">
            <PulsingCore />
            <AIVoiceVisualizer />
          </div>
        </div>
      </div>

      {/* Bottom: Live ticker */}
      <div className="relative z-10">
        <div className="flex items-center gap-2 bg-white/10 backdrop-blur-md border border-white/15 rounded-2xl px-5 py-3">
          <span className="w-2 h-2 rounded-full bg-[#34D399] animate-pulse flex-shrink-0" />
          <AnimatePresence mode="wait">
            <motion.p
              key={ticker}
              initial={{ opacity: 0, y: 8 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -8 }}
              className="text-sm font-semibold text-white/90"
            >
              {FEATURES[ticker]}
            </motion.p>
          </AnimatePresence>
        </div>
        <div className="flex items-center justify-between mt-4">
          {['256-BIT TLS', 'ENCRYPTED', '24/7 ONLINE', 'AADHAAR COMPLIANT'].map(b => (
            <span key={b} className="text-[9px] font-bold text-white/40 font-mono uppercase tracking-wider flex items-center gap-1">
              <Check className="w-2.5 h-2.5 text-[#34D399]" /> {b}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

interface AuthGatewayProps {
  onSuccess?: () => void;
  /** Open directly on the "set new password" form (visitor arrived from a reset email). */
  forceReset?: boolean;
  /** Shown above the card, e.g. why this page asks the visitor to sign in. */
  notice?: React.ReactNode;
}

/** Turns raw auth/API errors into a message a customer can act on. Never shows internal codes. */
function friendlyAuthError(err: any, fallback: string): string {
  const raw = String(err?.message || '');
  if (/UNAUTHORIZED_ACCESS/.test(raw)) return 'We could not reach the sign-up service. Please refresh the page and try again.';
  if (/DUPLICATE_EMAIL|already exists|already registered/i.test(raw)) return 'An account with this email already exists. Please sign in instead.';
  if (/DISPOSABLE_EMAIL/i.test(raw)) return 'Temporary or disposable email addresses are not allowed. Please use your permanent email.';
  // No account enumeration: the same words whether or not the email exists. The second sentence covers
  // a sign-up that was never confirmed and then used Google, which removes the unconfirmed password
  // login (Supabase identity linking) — live client, 2026-12-16.
  if (/Invalid login credentials/i.test(raw)) return 'Incorrect email or password. If you have signed in with Google before, use Continue with Google, or choose Forgot password to set a password.';
  if (/Email not confirmed/i.test(raw)) return 'Please confirm your email first. Check your inbox for the verification link.';
  if (/rate limit|429|too many/i.test(raw)) return 'Too many attempts. Please wait a few minutes and try again.';
  if (/same password|different from the old/i.test(raw)) return 'Your new password must be different from your old password.';
  if (/session missing|session_not_found|JWT/i.test(raw)) return 'This reset link has expired or was already used. Request a new one.';
  return raw || fallback;
}

export default function AuthGateway({ onSuccess, forceReset = false, notice }: AuthGatewayProps = {}) {
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot' | 'reset'>(() => {
    if (forceReset || initialAuthRedirect.isRecovery) return 'reset';
    if (initialAuthRedirect.linkExpired) return 'forgot';
    if (typeof window !== 'undefined') {
      const path = window.location.pathname.toLowerCase();
      const search = window.location.search.toLowerCase();
      if (path.includes('signup') || path.includes('register') || search.includes('mode=signup')) {
        return 'signup';
      }
    }
    return 'signin';
  });
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [fullName, setFullName] = useState('');
  const [accountType, setAccountType] = useState('Individual');
  const [contactNumber, setContactNumber] = useState('');
  const [contactCountry, setContactCountry] = useState('IN');
  const [phoneIntl, setPhoneIntl] = useState<PhoneIntlModule | null>(null);
  // Field checks are shown once the customer leaves a field (not while typing).
  const [emailTouched, setEmailTouched] = useState(false);
  const [phoneTouched, setPhoneTouched] = useState(false);
  // "Resend verification link": the address waiting for confirmation, and a 60 s cooldown.
  const [pendingVerifyEmail, setPendingVerifyEmail] = useState('');
  const [resendCooldown, setResendCooldown] = useState(0);
  const [loading, setLoading] = useState(false);
  // A failed or expired email/OAuth link is explained once, on arrival.
  // A notice left by the dashboard (a new account refused while sign-ups are paused) wins.
  const [error, setError] = useState(() => {
    try {
      const notice = sessionStorage.getItem(AUTH_NOTICE_KEY);
      if (notice) { sessionStorage.removeItem(AUTH_NOTICE_KEY); return notice; }
    } catch { /* private mode */ }
    return initialAuthRedirect.errorMessage || '';
  });
  // Admin-panel switch: new sign-ups paused (the server refuses them either way).
  const platform = usePlatformState();
  const [message, setMessage] = useState('');
  const [honeypot, setHoneypot] = useState('');

  // Terms and Conditions & Terms of Use Consent Modal States
  const [showConsentModal, setShowConsentModal] = useState(false);
  const [termsAccepted, setTermsAccepted] = useState(false);
  const [termsOfUseAccepted, setTermsOfUseAccepted] = useState(false);
  const [submittingConsent, setSubmittingConsent] = useState(false);
  // One mobile number, one account: the server refused the number because another account has it.
  const [duplicateNumberText, setDuplicateNumberText] = useState('');

  useEffect(() => {
    // Check if redirect contains password reset token / recovery type
    if (typeof window !== 'undefined') {
      const hash = window.location.hash;
      const search = window.location.search;
      const path = window.location.pathname.toLowerCase();
      if (hash.includes('type=recovery') || search.includes('type=recovery')) {
        setMode('reset');
      } else if (path.includes('signup') || path.includes('register') || search.includes('mode=signup')) {
        setMode('signup');
      }
    }

    const { data: { subscription } } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'PASSWORD_RECOVERY') {
        setMode('reset');
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  const handleConfirmConsentAndSignUp = async () => {
    if (!termsAccepted || !termsOfUseAccepted) {
      setError('You must accept both the Terms and Conditions and Terms of Use to create an account.');
      return;
    }

    setSubmittingConsent(true);
    setLoading(true);
    setError('');
    setMessage('');
    try {
      // 1. Authoritative Pre-validation Gate (Normalization, Duplicate Detection, Disposable Email Blocking & Honeypot)
      // (apiClient throws on any non-success response, so reaching the next line means it passed.)
      const intl = phoneIntl || await loadPhoneIntl();
      const localPhone = intl.validateContactNumber(contactNumber, contactCountry);
      const validateRes = await apiClient.post('/api/v2/user/validate-signup', {
        email: email.trim(),
        fullName: fullName.trim(),
        contactNumber: localPhone.ok ? localPhone.e164 : contactNumber.trim(),
        contactCountry,
        honeypot: honeypot.trim(),
      });

      const canonicalEmail = validateRes.data?.data?.normalizedEmail || email.trim().toLowerCase();
      const canonicalPhone: string = validateRes.data?.data?.normalizedContactNumber || (localPhone.ok ? localPhone.e164 : '');

      // 2. Record legal consent with canonical email
      try {
        await apiClient.post('/api/v2/user/consent', {
          email: canonicalEmail,
          fullName: fullName.trim(),
          termsAndConditions: true,
          termsOfUse: true,
          privacyPolicy: true,
          consentVersion: 'v1.0',
          honeypot: honeypot.trim(),
        });
      } catch (consentErr: any) {
        console.warn('Consent logging warning:', consentErr);
      }

      // 3. Perform Supabase registration with canonical normalized email
      const redirectUrl = `${window.location.origin}/dashboard`;
      const { data, error: signUpError } = await supabase.auth.signUp({
        email: canonicalEmail,
        password,
        options: {
          emailRedirectTo: redirectUrl,
          data: {
            full_name: fullName.trim(),
            contact_number: canonicalPhone,
            account_type_selected: accountType,
            has_consented_terms: true,
          },
        },
      });
      if (signUpError) throw signUpError;

      setShowConsentModal(false);

      if (data?.session) {
        if (onSuccess) onSuccess();
      } else {
        setMessage('A verification link has been sent to your email. Please confirm to activate your workspace.');
        setPendingVerifyEmail(canonicalEmail);
        setMode('signin');
      }
    } catch (err: any) {
      setShowConsentModal(false);
      if (err?.code === 'DUPLICATE_CONTACT_NUMBER') {
        // Shown as a dialog, not a line of red text, so the person sees it and chooses what to do.
        setDuplicateNumberText(String(err.message || ''));
        return;
      }
      setError(friendlyAuthError(err, 'An unexpected error occurred during signup.'));
    } finally {
      setSubmittingConsent(false);
      setLoading(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setMessage('');

    if (mode === 'signup') {
      if (!fullName.trim()) {
        setError('Please enter your full name.');
        return;
      }
      // Field problems are shown under the field itself (one message, next to what needs fixing).
      if (!isValidEmailFormat(email)) {
        setEmailTouched(true);
        document.getElementById('auth-email')?.focus();
        return;
      }
      const intl = phoneIntl || await loadPhoneIntl();
      const phoneCheck = intl.validateContactNumber(contactNumber, contactCountry);
      if (!phoneCheck.ok) {
        setPhoneTouched(true);
        document.getElementById('auth-contact-number')?.focus();
        return;
      }
      const policyError = passwordPolicyError(password);
      if (policyError) {
        setError(policyError);
        return;
      }
      // Mandatory popup modal box appears on signup
      setShowConsentModal(true);
      return;
    }

    // Emails are case-insensitive; always send the trimmed, lower-case form.
    const cleanEmail = email.trim().toLowerCase();
    if (mode !== 'reset' && !isValidEmailFormat(cleanEmail)) {
      setError('Please enter a valid email address, for example you@company.com.');
      return;
    }
    if (mode === 'reset') {
      const policyError = passwordPolicyError(password);
      if (policyError) {
        setError(policyError);
        return;
      }
    }

    setLoading(true);
    try {
      if (mode === 'signin') {
        const { error: signInError } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
        if (signInError) {
          // Signed up but never clicked the link: offer to send it again.
          if (/Email not confirmed/i.test(signInError.message || '')) setPendingVerifyEmail(cleanEmail);
          throw signInError;
        }
        if (onSuccess) onSuccess();
      } else if (mode === 'forgot') {
        const { error: resetError } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
          redirectTo: `${window.location.origin}/dashboard`,
        });
        // Rate limiting is the only failure worth showing. Anything else gets the same neutral
        // answer as success, so this form cannot be used to discover which emails have accounts.
        if (resetError && /rate limit|429|too many/i.test(resetError.message || '')) throw resetError;
        setMessage('If an account exists for that email, a password reset link is on its way. Please check your inbox and spam folder.');
      } else if (mode === 'reset') {
        const { error: updateError } = await supabase.auth.updateUser({ password });
        if (updateError) throw updateError;
        setPassword('');
        if (typeof window !== 'undefined' && window.location.hash) {
          window.history.replaceState(null, '', window.location.pathname);
        }
        // The reset link already signed the visitor in, so go straight to the dashboard.
        const { data: sessionData } = await supabase.auth.getSession();
        if (sessionData?.session && onSuccess) {
          onSuccess();
        } else {
          setMessage('Password updated. Please sign in with your new password.');
          setMode('signin');
        }
      }
    } catch (err: any) {
      setError(friendlyAuthError(err, 'An unexpected error occurred.'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (mode !== 'signup' || phoneIntl) return;
    let alive = true;
    loadPhoneIntl().then((m) => { if (alive) setPhoneIntl(m); }).catch(() => { /* retried on submit */ });
    return () => { alive = false; };
  }, [mode, phoneIntl]);

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((s) => s - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const handleResendVerification = async () => {
    if (!pendingVerifyEmail || resendCooldown > 0) return;
    setError('');
    setResendCooldown(60);
    const { error: resendError } = await supabase.auth.resend({
      type: 'signup',
      email: pendingVerifyEmail,
      options: { emailRedirectTo: `${window.location.origin}/dashboard` },
    });
    if (resendError && /rate limit|429|too many|seconds/i.test(resendError.message || '')) {
      setError('Please wait a minute before asking for another link.');
      return;
    }
    // Same answer either way, so this cannot reveal which addresses have accounts.
    setMessage(`If ${pendingVerifyEmail} is waiting for confirmation, a new verification link is on its way. Check your inbox and spam folder.`);
  };

  const handleGoogleOAuth = async () => {
    setError('');
    // One click: pressing this button under the notice "By continuing with Google ... you agree to our
    // Terms and Privacy Policy" is the consent; it is recorded on return (lib/signInIntent.ts). A visitor
    // who started on the Product Guide goes back to it after signing in.
    rememberGoogleContinueConsent();
    if (window.location.pathname === '/guide') rememberGuideReturn();
    try {
      // Sign-in asks Google for the basic profile only. Google Calendar is connected separately from
      // Dashboard > Integrations (owner instruction 2026-12-15: no calendar option on the login page).
      const options = {
        redirectTo: `${window.location.origin}/dashboard`
      };
      const { error: oauthError } = await supabase.auth.signInWithOAuth({
        provider: 'google',
        options
      });
      if (oauthError) throw oauthError;
    } catch (err: any) {
      takeGoogleContinueConsent();
      takeGuideReturn();
      setError(friendlyAuthError(err, 'Google sign-in failed. Please try again.'));
    }
  };

  const phoneStatus = contactNumber.trim() && phoneIntl ? phoneIntl.validateContactNumber(contactNumber, contactCountry) : null;
  const emailInvalid = emailTouched && email.trim() !== '' && !isValidEmailFormat(email);
  const emailSuggestion = mode === 'signup' || mode === 'signin' ? suggestEmailCorrection(email) : null;

  const inputClass = "w-full px-4 py-3 text-sm bg-[#FAF8F5] border border-[#EADEC9] rounded-2xl text-[#0F172A] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#059669]/40 focus:border-[#059669]/50 transition-all font-medium";
  const labelClass = "text-xs font-bold text-slate-600 uppercase tracking-wider block mb-1.5 font-mono";

  return (
    <div className="min-h-screen w-full flex bg-[#FAF8F5]">
      {/* LEFT: AI showcase panel */}
      <LeftPanel />

      {/* RIGHT: Form */}
      <div className="flex-1 flex items-center justify-center px-6 py-10 relative overflow-hidden">
        {/* Mobile bg blobs */}
        <div className="absolute top-0 right-0 w-64 h-64 rounded-full opacity-20 -translate-x-1/2 -translate-y-1/2"
          style={{ background: 'radial-gradient(circle, #D1FAE5, transparent)' }} />
        <div className="absolute bottom-0 left-0 w-48 h-48 rounded-full opacity-15 translate-x-1/4 translate-y-1/4"
          style={{ background: 'radial-gradient(circle, #FEF3C7, transparent)' }} />

        <motion.div
          initial={{ opacity: 0, y: 24 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.55, ease: [0.22, 1, 0.36, 1] }}
          className="w-full max-w-md relative z-10"
        >
          {/* Mobile: show mini visualizer */}
          <div className="lg:hidden mb-6 p-4 rounded-2xl text-center"
            style={{ background: 'linear-gradient(135deg, #1B4332, #0D2B20)' }}>
            <AIVoiceVisualizer />
            <p className="text-white/60 text-xs mt-2 font-mono">Claritiy Voice — AI Voice Platform</p>
          </div>

          {notice && <div className="mb-4" data-testid="auth-notice">{notice}</div>}

          {/* Card */}
          <div
            className="bg-white rounded-[28px] border border-[#EADEC9] overflow-hidden"
            style={{ boxShadow: '0 20px 60px rgba(0,0,0,0.08), 0 4px 16px rgba(0,0,0,0.04)' }}
          >
            {/* Header stripe */}
            <div
              className="px-8 py-6 text-center"
              style={{ background: 'linear-gradient(135deg, #F0FDF4 0%, #ECFDF5 100%)', borderBottom: '1px solid #D1FAE5' }}
            >
              <h2 className="text-xl font-extrabold text-[#0F172A] tracking-tight" style={{ fontFamily: "'Clash Display', sans-serif" }}>
                {mode === 'signin' ? 'Welcome Back' : mode === 'signup' ? 'Create Workspace' : mode === 'forgot' ? 'Reset Password' : 'Set New Password'}
              </h2>
              <p className="text-xs text-slate-500 mt-1 font-medium">
                {mode === 'signin'
                  ? 'Sign in to your AI voice agent dashboard'
                  : mode === 'signup'
                  ? 'Start building AI calling agents'
                  : mode === 'forgot'
                  ? 'Enter your email to receive a reset link'
                  : 'Choose a strong new password'}
              </p>
            </div>

            <div className="p-7 space-y-5">
              {/* Tab switcher */}
              {(mode === 'signin' || mode === 'signup') && (
                <div className="flex bg-[#FAF8F5] p-1 rounded-2xl border border-[#EADEC9]">
                  {(['signin', 'signup'] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => { setMode(m); setError(''); setMessage(''); }}
                      className={`flex-1 flex items-center justify-center gap-1.5 py-2.5 text-xs font-bold rounded-xl transition-all ${mode === m
                        ? 'bg-white text-[#059669] shadow-sm border border-[#EADEC9]'
                        : 'text-slate-400 hover:text-slate-700'
                        }`}
                    >
                      {m === 'signin' ? <LogIn className="w-3.5 h-3.5" /> : <UserPlus className="w-3.5 h-3.5" />}
                      {m === 'signin' ? 'Sign In' : 'Sign Up'}
                    </button>
                  ))}
                </div>
              )}

              {/* Error/success banners */}
              {mode === 'signup' && platform.signupsPaused && (
                <div role="status" className="bg-amber-50 border border-amber-200 text-amber-800 rounded-2xl p-3.5 text-xs">
                  {platform.signupsPausedMessage || 'New sign-ups are paused right now. Existing customers can still sign in.'}
                </div>
              )}
              <AnimatePresence>
                {error && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="bg-red-50 border border-red-200 text-red-600 rounded-2xl p-3.5 text-xs flex items-start gap-2.5"
                  >
                    <ShieldAlert className="w-4 h-4 mt-0.5 flex-shrink-0" />
                    <p className="font-medium">{error}</p>
                  </motion.div>
                )}
                {message && (
                  <motion.div
                    initial={{ opacity: 0, height: 0 }}
                    animate={{ opacity: 1, height: 'auto' }}
                    exit={{ opacity: 0, height: 0 }}
                    className="bg-emerald-50 border border-emerald-200 text-emerald-700 rounded-2xl p-3.5 text-xs font-semibold leading-relaxed"
                  >
                    ✅ {message}
                    {pendingVerifyEmail && mode === 'signin' && (
                      <button
                        type="button"
                        onClick={handleResendVerification}
                        disabled={resendCooldown > 0}
                        className="mt-2 block text-[#047857] underline underline-offset-2 disabled:no-underline disabled:opacity-60"
                      >
                        {resendCooldown > 0 ? `Resend link in ${resendCooldown}s` : 'Didn\'t get the email? Resend verification link'}
                      </button>
                    )}
                  </motion.div>
                )}
                {!message && error && pendingVerifyEmail && mode === 'signin' && (
                  <motion.div initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="-mt-2 text-xs">
                    <button
                      type="button"
                      onClick={handleResendVerification}
                      disabled={resendCooldown > 0}
                      className="font-semibold text-[#059669] hover:underline disabled:opacity-60 disabled:no-underline"
                    >
                      {resendCooldown > 0 ? `Resend link in ${resendCooldown}s` : 'Resend verification link'}
                    </button>
                  </motion.div>
                )}
              </AnimatePresence>

              {/* Form */}
              <form onSubmit={handleSubmit} className="space-y-4">
                {/* Anti-Bot Honeypot — Hidden from legitimate human users */}
                <div style={{ position: 'absolute', left: '-9999px', opacity: 0, height: 0, pointerEvents: 'none' }} aria-hidden="true">
                  <input
                    type="text"
                    name="_claritiy_voice_agent_hp"
                    tabIndex={-1}
                    autoComplete="off"
                    value={honeypot}
                    onChange={e => setHoneypot(e.target.value)}
                  />
                </div>
                <AnimatePresence>
                  {mode === 'signup' && (
                    <motion.div
                      initial={{ opacity: 0, height: 0 }}
                      animate={{ opacity: 1, height: 'auto' }}
                      exit={{ opacity: 0, height: 0 }}
                      className="space-y-4 overflow-hidden"
                    >
                      <div>
                        <label htmlFor="auth-full-name" className={labelClass}>Full Name</label>
                        <input id="auth-full-name" type="text" required autoComplete="name" maxLength={100} value={fullName}
                          onChange={e => setFullName(e.target.value)} className={inputClass} />
                      </div>
                      <div>
                        <label htmlFor="auth-account-type" className={labelClass}>Account Type</label>
                        <SmoothSelect
                          id="auth-account-type"
                          value={accountType}
                          onChange={setAccountType}
                          className={inputClass}
                          options={[
                            { value: 'Individual', label: 'Individual' },
                            { value: 'Company', label: 'Company / Enterprise' },
                            { value: 'Agency', label: 'Agency / Partner' },
                          ]}
                        />
                      </div>
                      <div>
                        <label htmlFor="auth-contact-number" className={labelClass}>Contact Number</label>
                        <React.Suspense fallback={<div className={inputClass} aria-hidden="true">&nbsp;</div>}>
                        <CountryPhoneInput
                          id="auth-contact-number"
                          country={contactCountry}
                          national={contactNumber}
                          onCountryChange={(c) => { setContactCountry(c); }}
                          onNationalChange={setContactNumber}
                          onBlur={() => setPhoneTouched(true)}
                          invalid={phoneTouched && phoneStatus !== null && !phoneStatus.ok}
                          inputClass={inputClass}
                        />
                        </React.Suspense>
                        {phoneTouched && phoneStatus && !phoneStatus.ok ? (
                          <p role="alert" className="text-[11px] text-rose-600 mt-1 font-medium">{phoneStatus.error}</p>
                        ) : phoneStatus?.ok ? (
                          <p className="text-[11px] text-emerald-700 mt-1 font-medium flex items-center gap-1"><CheckCircle2 className="w-3 h-3" /> Valid number: {phoneStatus.e164}</p>
                        ) : (
                          <p className="text-[11px] text-slate-500 mt-1">
                            {contactCountry === 'IN' ? '10-digit mobile number.' : 'Your number without the country code.'} Pick another country from the code list.
                          </p>
                        )}
                      </div>
                    </motion.div>
                  )}
                </AnimatePresence>

                {mode !== 'reset' && (
                  <div>
                    <label htmlFor="auth-email" className={labelClass}>Email Address</label>
                    <div className="relative">
                      <Mail className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                      <input id="auth-email" type="email" required autoComplete="email" maxLength={254} value={email}
                        onChange={e => setEmail(e.target.value)}
                        onBlur={() => setEmailTouched(true)}
                        aria-invalid={emailInvalid || undefined}
                        className={`${inputClass} pl-10 ${emailInvalid ? 'border-rose-300' : ''}`} />
                    </div>
                    {emailInvalid && (
                      <p role="alert" className="text-[11px] text-rose-600 mt-1 font-medium">Please enter a valid email address, like name@example.com.</p>
                    )}
                    {!emailInvalid && emailSuggestion && (
                      <p className="text-[11px] text-amber-700 mt-1 font-medium">
                        Did you mean{' '}
                        <button type="button" onClick={() => setEmail(emailSuggestion)} className="font-bold underline underline-offset-2">{emailSuggestion}</button>?
                      </p>
                    )}
                  </div>
                )}

                {(mode === 'signin' || mode === 'signup' || mode === 'reset') && (
                  <div>
                    <div className="flex items-center justify-between mb-1.5">
                      <label htmlFor="auth-password" className={labelClass} style={{ marginBottom: 0 }}>
                        {mode === 'reset' ? 'New Password' : 'Password'}
                      </label>
                      {mode === 'signin' && (
                        <button
                          type="button"
                          onClick={() => { setMode('forgot'); setError(''); setMessage(''); }}
                          className="text-xs font-semibold text-[#059669] hover:underline"
                        >
                          Forgot password?
                        </button>
                      )}
                    </div>
                    <div className="relative">
                      <Lock className="absolute left-4 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400 pointer-events-none" />
                      <input
                        id="auth-password"
                        type={showPassword ? 'text' : 'password'}
                        required
                        autoComplete={mode === 'signin' ? 'current-password' : 'new-password'}
                        value={password}
                        onChange={e => setPassword(e.target.value)}
                        className={`${inputClass} pl-10 pr-11`}
                      />
                      <button
                        type="button"
                        onClick={() => setShowPassword(v => !v)}
                        className="absolute right-4 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 transition-colors"
                      >
                        {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                      </button>
                    </div>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={loading}
                  className="w-full py-3.5 rounded-2xl font-bold text-sm text-white transition-all hover:scale-[1.02] active:scale-95 disabled:opacity-50 disabled:cursor-not-allowed"
                  style={{
                    background: 'linear-gradient(135deg, #059669 0%, #10B981 100%)',
                    boxShadow: '0 6px 20px rgba(5,150,105,0.3)',
                  }}
                >
                  {loading
                    ? '⏳ Processing…'
                    : mode === 'signin'
                    ? '🔐 Sign In to Dashboard'
                    : mode === 'signup'
                    ? '🚀 Create Account'
                    : mode === 'forgot'
                    ? '📩 Send Reset Link'
                    : '🔒 Update Password'}
                </button>
              </form>

              {(mode === 'forgot' || mode === 'reset') && (
                <div className="text-center pt-2">
                  <button
                    type="button"
                    onClick={() => { setMode('signin'); setError(''); setMessage(''); }}
                    className="text-xs font-bold text-slate-600 hover:text-slate-900 transition-colors"
                  >
                    ← Back to Sign In
                  </button>
                </div>
              )}

              {/* Divider */}
              <div className="flex items-center gap-3">
                <div className="flex-1 h-px bg-[#EADEC9]" />
                <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">or</span>
                <div className="flex-1 h-px bg-[#EADEC9]" />
              </div>

              {/* Google */}
              <button
                onClick={handleGoogleOAuth}
                className="w-full py-3 rounded-2xl bg-white border border-[#EADEC9] font-semibold text-sm text-[#0F172A] hover:border-[#059669]/40 hover:shadow-md transition-all flex items-center justify-center gap-2.5"
              >
                <svg className="w-4 h-4" viewBox="0 0 24 24">
                  <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"/>
                  <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"/>
                  <path fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"/>
                  <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"/>
                </svg>
                Continue with Google
              </button>

              {/* Footer note */}
              <p className="text-center text-[11px] text-slate-500 leading-relaxed" data-testid="auth-terms-notice">
                By continuing with Google or email, you confirm that you are 18 or older and agree to our{' '}
                <a href="/terms" onClick={(e) => { e.preventDefault(); window.history.pushState({}, '', '/terms'); window.dispatchEvent(new Event('popstate')); }} className="text-[#059669] font-semibold cursor-pointer hover:underline">Terms of Service</a>{' '}
                and{' '}
                <a href="/privacy" onClick={(e) => { e.preventDefault(); window.history.pushState({}, '', '/privacy'); window.dispatchEvent(new Event('popstate')); }} className="text-[#059669] font-semibold cursor-pointer hover:underline">Privacy Policy</a>.
              </p>
            </div>
          </div>

          {/* Trust strip below card */}
          <div className="flex items-center justify-center gap-4 mt-5">
            {/* Each badge must be true (Security page): the old MSME and raw-log badges were not. */}
            {['TLS ENCRYPTED', 'NO CARD DETAILS STORED', 'RECORDING OFF BY DEFAULT'].map(b => (
              <span key={b} className="text-[9px] font-bold text-slate-400 font-mono uppercase tracking-wider flex items-center gap-1">
                <Check className="w-2.5 h-2.5 text-[#059669]" /> {b}
              </span>
            ))}
          </div>
        </motion.div>
      </div>

      {/* ── MANDATORY SIGNUP CONSENT POPUP MODAL ── */}
      <AnimatePresence>
        {showConsentModal && (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md">
            <motion.div
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="w-full max-w-lg bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden text-slate-800"
              style={{ fontFamily: "'Outfit', sans-serif" }}
            >
              {/* Header */}
              <div
                className="p-6 text-center border-b border-emerald-100 relative"
                style={{ background: 'linear-gradient(135deg, #F0FDF4 0%, #ECFDF5 100%)' }}
              >
                <button
                  type="button"
                  onClick={() => setShowConsentModal(false)}
                  className="absolute top-4 right-4 p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition-colors"
                >
                  <X className="w-4 h-4" />
                </button>
                <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-600 flex items-center justify-center mx-auto mb-3">
                  <ShieldCheck className="w-6 h-6 text-emerald-600" />
                </div>
                <h3
                  className="text-lg font-extrabold text-slate-900"
                  style={{ fontFamily: "'Clash Display', 'Outfit', sans-serif" }}
                >
                  Terms of Service & Regulatory Consent
                </h3>
                <p className="text-xs text-slate-500 mt-1">
                  Mandatory agreement before activating your Claritiy Voice workspace.
                </p>
              </div>

              {/* Content summary */}
              <div className="p-6 space-y-4 text-xs">
                {error && (
                  <div className="p-3 rounded-xl bg-red-50 text-red-700 border border-red-200 font-semibold flex items-center gap-2">
                    <AlertCircle className="w-4 h-4 shrink-0 text-red-600" />
                    <span>{error}</span>
                  </div>
                )}

                <div className="p-4 bg-slate-50 rounded-2xl border border-slate-200/70 space-y-2.5 max-h-48 overflow-y-auto leading-relaxed text-slate-600">
                  <p className="font-bold text-slate-800">Please review and confirm your adherence to platform rules:</p>
                  <ul className="list-disc pl-4 space-y-1.5">
                    <li>
                      <strong>Acceptable Telephony Use:</strong> All outbound and inbound conversational voice agents must comply with applicable telecommunications carrier rules, DoT & TRAI guidelines, and national Do-Not-Call (DND) directories.
                    </li>
                    <li>
                      <strong>Identity & Verification:</strong> You agree that all organization, tax (PAN/GSTIN), and representative identity details (Aadhaar) provided are accurate and authentic.
                    </li>
                    <li>
                      <strong>Caller Consent & Audio Privacy:</strong> Voice recordings and call transcripts must strictly follow required consent regulations under applicable privacy laws.
                    </li>
                    <li>
                      <strong>Strict Anti-Abuse Policy:</strong> Unauthorized robocalling, harassment, fraudulent caller ID spoofing, or illegal solicitation is strictly prohibited.
                    </li>
                  </ul>
                  <div className="pt-2 flex gap-4 text-[11px] font-bold text-emerald-700">
                    <a href="/terms" target="_blank" rel="noopener noreferrer" className="hover:underline flex items-center gap-1">
                      Read Full Terms of Service <ExternalLink className="w-3 h-3" />
                    </a>
                    <a href="/privacy" target="_blank" rel="noopener noreferrer" className="hover:underline flex items-center gap-1">
                      Privacy Policy <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                </div>

                {/* Checkboxes */}
                <div className="space-y-3 pt-1">
                  <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={termsAccepted}
                      onChange={(e) => setTermsAccepted(e.target.checked)}
                      className="mt-0.5 h-4 w-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                    />
                    <span className="text-xs text-slate-700 leading-normal">
                      I have read, understood, and accept the <strong>Claritiy Voice Terms and Conditions</strong>.
                    </span>
                  </label>

                  <label className="flex items-start gap-3 p-3 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 cursor-pointer transition-colors">
                    <input
                      type="checkbox"
                      checked={termsOfUseAccepted}
                      onChange={(e) => setTermsOfUseAccepted(e.target.checked)}
                      className="mt-0.5 h-4 w-4 text-emerald-600 rounded border-slate-300 focus:ring-emerald-500 cursor-pointer"
                    />
                    <span className="text-xs text-slate-700 leading-normal">
                      I agree to the <strong>Terms of Use</strong> and give my explicit consent to follow all platform regulations and telecommunications policies.
                    </span>
                  </label>
                </div>
              </div>

              {/* Footer buttons */}
              <div className="p-5 bg-slate-50 border-t border-slate-100 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowConsentModal(false)}
                  className="py-2.5 px-4 rounded-xl font-bold text-xs text-slate-600 hover:text-slate-800 transition-colors cursor-pointer"
                >
                  Decline & Go Back
                </button>
                <button
                  type="button"
                  onClick={handleConfirmConsentAndSignUp}
                  disabled={!termsAccepted || !termsOfUseAccepted || submittingConsent}
                  className="py-2.5 px-6 rounded-xl font-bold text-xs text-white bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 disabled:cursor-not-allowed transition-all flex items-center gap-2 shadow-xs cursor-pointer"
                >
                  {submittingConsent ? (
                    <>
                      <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Creating Workspace…
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" /> I Agree & Create Account
                    </>
                  )}
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>

      {/* ── ONE MOBILE NUMBER, ONE ACCOUNT ── */}
      <AnimatePresence>
        {duplicateNumberText && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 backdrop-blur-md"
            onKeyDown={(e) => { if (e.key === 'Escape') setDuplicateNumberText(''); }}
          >
            <motion.div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="duplicate-number-title"
              aria-describedby="duplicate-number-text"
              initial={{ opacity: 0, scale: 0.95, y: 16 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.95, y: 16 }}
              className="w-full max-w-md bg-white rounded-3xl shadow-2xl border border-slate-200 overflow-hidden text-slate-800"
              style={{ fontFamily: "'Outfit', sans-serif" }}
            >
              <div className="p-6 text-center">
                <div className="w-12 h-12 rounded-2xl bg-amber-500/10 flex items-center justify-center mx-auto mb-3">
                  <Phone className="w-6 h-6 text-amber-600" />
                </div>
                <h3
                  id="duplicate-number-title"
                  className="text-lg font-extrabold text-slate-900"
                  style={{ fontFamily: "'Clash Display', 'Outfit', sans-serif" }}
                >
                  This mobile number is already registered
                </h3>
                <p id="duplicate-number-text" className="text-sm text-slate-600 mt-2 leading-relaxed break-words">
                  {duplicateNumberText}
                </p>
              </div>
              <div className="p-5 bg-slate-50 border-t border-slate-100 flex flex-col-reverse sm:flex-row items-stretch sm:items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setDuplicateNumberText('');
                    setMode('signin');
                    setError('');
                    setMessage('');
                  }}
                  className="py-2.5 px-4 rounded-xl font-bold text-sm text-slate-700 border border-slate-200 bg-white hover:bg-slate-100 transition-colors cursor-pointer"
                >
                  Sign in instead
                </button>
                <button
                  type="button"
                  autoFocus
                  onClick={() => {
                    setDuplicateNumberText('');
                    setContactNumber('');
                    setPhoneTouched(false);
                    setError('');
                    window.setTimeout(() => document.getElementById('auth-contact-number')?.focus(), 0);
                  }}
                  className="py-2.5 px-5 rounded-xl font-bold text-sm text-white bg-emerald-600 hover:bg-emerald-700 transition-colors cursor-pointer"
                >
                  Use a different number
                </button>
              </div>
            </motion.div>
          </div>
        )}
      </AnimatePresence>
    </div>
  );
}
