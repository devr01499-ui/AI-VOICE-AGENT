import { savePendingPlan, readPendingPlan, clearPendingPlan } from "../lib/pendingPlan";
import { useState, useEffect } from "react";
import { motion } from "motion/react";
import { Check, Loader2 } from "lucide-react";
import { API_BASE } from "../api";
import { formatInr, effectiveRate, PLAN_VALIDITY_DAYS, NUMBER_RELEASE_GRACE_DAYS, usePublicPlans, useDashboardTestPlan } from '../lib/plans';
import { supabase } from "../lib/supabaseClient";
import { loadRazorpay, prefetchRazorpay } from "../lib/razorpay";
import { showDialog, showErrorDialog } from '../lib/systemDialog';

declare global {
  interface Window {
    Razorpay: any;
  }
}

type Page = any;

interface PricingProps {
  setPage?: (p: Page) => void;
  isDashboard?: boolean;
}

export default function Pricing({ setPage, isDashboard }: PricingProps) {
  // Live prices and limits from the server (set in the admin Control Panel); plans taken off sale are hidden.
  const livePlans = usePublicPlans();
  // TEMPORARY client-test plan (owner 2026-12-06): dashboard only, never on the public page.
  const liveTestPlan = useDashboardTestPlan();
  const testPlan = isDashboard ? liveTestPlan : null;
  const [purchasingPlan, setPurchasingPlan] = useState<string | null>(null);

  // Checkout code loads in the background on this page only (it used to load on every page).
  useEffect(() => { prefetchRazorpay(); }, []);
  const waitForRazorpay = () => loadRazorpay();

  const handlePurchase = async (planName: string, price: number) => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    if (!token) {
      if (typeof window !== 'undefined') {
        sessionStorage.setItem('selected_plan_tier', planName);
        savePendingPlan(planName, price);
      }
      const choice = await showDialog({
        tone: 'info',
        title: 'Sign in to continue',
        message: `Sign in or create your account to buy the ${planName} Plan. We bring you straight back to checkout.`,
        testId: 'pricing-sign-in-dialog',
        actions: [
          { label: 'Not now', value: 'cancel', kind: 'secondary' },
          { label: 'Sign in or sign up', value: 'go', kind: 'primary' },
        ],
      });
      if (choice === 'go') {
        if (setPage) setPage('dashboard');
        else window.location.assign('/login');
      }
      return;
    }

    setPurchasingPlan(planName);
    try {
      const isLoaded = await waitForRazorpay();
      if (!isLoaded) throw new Error('Payment system failed to load. Please refresh.');

      const orderRes = await fetch(`${API_BASE}/api/v2/billing/create-plan-order`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Authorization': `Bearer ${typeof window !== 'undefined' ? localStorage.getItem('token') : ''}`,
        },
        body: JSON.stringify({ planName })
      });
      const orderData = await orderRes.json();
      
      if (!orderData.success) {
        const errorMsg = typeof orderData.error === 'object' && orderData.error !== null 
          ? orderData.error.message 
          : orderData.error;
        throw new Error(errorMsg || 'Order creation failed');
      }

      if (orderData.data?.mock === true || (orderData.data?.id && String(orderData.data.id).startsWith('order_mock_'))) {
        throw new Error('Payment system configuration check required.');
      }

      let profileEmail = '';
      try {
        const userRes = await supabase.auth.getUser();
        profileEmail = userRes.data?.user?.email || '';
      } catch {}

      if (!profileEmail) {
        try {
          const userStr = localStorage.getItem('user');
          if (userStr) {
            const parsed = JSON.parse(userStr);
            profileEmail = parsed.email || '';
          }
        } catch {}
      }

      const razorpayKey =
        orderData.data?.keyId ||
        orderData.data?.key ||
        (import.meta as any).env?.VITE_RAZORPAY_KEY_ID;
      if (!razorpayKey) throw new Error('Payments are not available right now. Please try again later.');

      const razorpayOrderId =
        orderData.data?.orderId ||
        orderData.data?.id;

      const options = {
        key: razorpayKey,
        amount: orderData.data.amount,
        currency: orderData.data.currency || 'INR',
        name: 'Claritiy Voice',
        description: `${planName} Plan Subscription`,
        order_id: razorpayOrderId,
        prefill: {
          email: profileEmail || '',
        },
        theme: {
          color: '#121212',
        },
        // Owner 2026-12-06: no EMI at checkout (card EMI and cardless EMI hidden; every other
        // method stays). Razorpay Checkout "Configure payment methods": config.display.hide.
        config: {
          display: {
            hide: [{ method: 'emi' }, { method: 'cardless_emi' }],
            preferences: { show_default_blocks: true },
          },
        },
        handler: async function (response: any) {
          try {
            const verifyPayload = {
              plan: planName,
              planName,
              orderId: response.razorpay_order_id,
              paymentId: response.razorpay_payment_id,
              signature: response.razorpay_signature,
              razorpay_order_id: response.razorpay_order_id,
              razorpay_payment_id: response.razorpay_payment_id,
              razorpay_signature: response.razorpay_signature,
            };

            const verifyRes = await fetch(`${API_BASE}/api/v2/billing/verify-plan`, {
              method: 'POST',
              headers: {
                'Content-Type': 'application/json',
                'Authorization': `Bearer ${typeof window !== 'undefined' ? localStorage.getItem('token') : ''}`,
              },
              body: JSON.stringify(verifyPayload)
            });
            const verifyData = await verifyRes.json().catch(() => ({}));
            // Success is shown ONLY after the server confirmed the payment with the gateway.
            if (verifyRes.ok && verifyData.success) {
              const activePlan = verifyData.data?.planName || planName;
              await showDialog({
                tone: 'success',
                title: verifyData.data?.alreadyActive ? 'Your plan is already active' : 'Payment successful',
                message: verifyData.data?.alreadyActive
                  ? `Your ${activePlan} Plan is already active.`
                  : `Your account is now on the ${activePlan} Plan. Your minutes and features are ready to use.`,
                testId: 'payment-success-dialog',
                actions: [{ label: 'Go to dashboard', value: 'go', kind: 'primary' }],
              });
              if (setPage) setPage('dashboard');
              else window.location.reload();
            } else if (verifyData.pending) {
              showDialog({
                tone: 'info',
                title: 'Payment is being confirmed',
                message: verifyData.error || 'Your payment is being processed. Your plan is activated automatically within a few minutes.',
                hint: `Payment ID: ${response.razorpay_payment_id}`,
                testId: 'payment-pending-dialog',
              });
            } else {
              showDialog({
                tone: 'error',
                title: 'We could not confirm this payment',
                message: verifyData.error || 'The payment could not be confirmed with the payment gateway.',
                hint: `If money was debited, write to support@claritiy.com with payment ID ${response.razorpay_payment_id} and we will sort it out.`,
                testId: 'payment-failed-dialog',
                actions: [{ label: 'Close', value: 'close', kind: 'secondary' }, { label: 'Contact support', kind: 'primary', go: { href: `mailto:support@claritiy.com?subject=${encodeURIComponent(`Payment ${response.razorpay_payment_id}`)}` } }],
              });
            }
          } catch (err: any) {
            showDialog({
              tone: 'error',
              title: 'We could not confirm this payment',
              message: 'The connection dropped while confirming your payment. If it went through, your plan is activated automatically within a few minutes.',
              hint: `If money was debited and the plan is not active, write to support@claritiy.com with payment ID ${response.razorpay_payment_id}.`,
              testId: 'payment-failed-dialog',
            });
          } finally {
            setPurchasingPlan(null);
          }
        },
        modal: {
          ondismiss: function () {
            setPurchasingPlan(null);
          }
        }
      };

      const rzp = new window.Razorpay(options);
      rzp.on('payment.failed', function (response: any) {
        showDialog({
          tone: 'error',
          title: 'Payment did not go through',
          message: response?.error?.description || 'The payment was declined.',
          hint: 'Please try again or use another payment method. If any amount was debited for a failed payment, your bank returns it automatically.',
          testId: 'payment-failed-dialog',
        });
        setPurchasingPlan(null);
      });
      rzp.open();
    } catch (err: any) {
      showErrorDialog(err, 'start the payment');
      setPurchasingPlan(null);
    }
  };

  useEffect(() => {
    const token = typeof window !== 'undefined' ? localStorage.getItem('token') : null;
    const pending = token ? readPendingPlan() : null;
    if (pending) {
      clearPendingPlan();
      handlePurchase(pending.planName, pending.price);
    }
  }, []);

  return (
    <div className={`${isDashboard ? "space-y-12 pb-12 pt-4 bg-transparent font-sans" : "space-y-20 pb-32 pt-28 bg-[color:var(--pa-page,#E5E3DC)] min-h-screen relative font-sans text-[color:var(--pa-ink,#121212)]"}`}>
      
      {!isDashboard && (
        <section className="px-6 max-w-5xl mx-auto text-center space-y-6 relative z-10">
          <div className="hatched-strip h-10 w-full mb-8" />
          
          <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-[var(--pa-r-card,2px)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] text-[color:var(--pa-ink,#121212)] text-xs font-mono uppercase tracking-wider">
            <span>|</span>
            <span>Bundled Minute Plans</span>
          </div>

          <motion.h1 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            className="text-4xl md:text-5xl lg:text-6xl font-normal md:font-medium text-[color:var(--pa-ink,#121212)] tracking-tight leading-[1.08] font-sans"
          >
            Simple Plans With Everything Included
          </motion.h1>

          <motion.p 
            initial={{ opacity: 0, y: 15 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.1 }}
            className="text-[color:var(--pa-body,#262523)] text-base md:text-lg max-w-3xl mx-auto font-sans leading-relaxed"
          >
            One price per plan covers speech recognition, AI reasoning and natural voices. No separate per-service fees.
          </motion.p>
        </section>
      )}

      {/* ── 3 Main Plan Cards Grid ───────────────────────────────────────── */}
      <section className="px-6 max-w-7xl mx-auto relative z-10">
        <div className="text-center max-w-3xl mx-auto mb-12 space-y-3">
          <span className="text-xs font-mono text-[color:var(--pa-ink,#121212)] uppercase tracking-widest">
            | PLANS & BUNDLED MINUTES
          </span>
          <h2 className="text-3xl md:text-4xl font-normal md:font-medium text-[color:var(--pa-ink,#121212)] font-sans tracking-tight">
            Choose The Capacity That Fits Your Operations
          </h2>
        </div>

        {testPlan && (
          <div data-testid="plan-card-test" className="mb-6 bg-[color:var(--pa-card,#EBE9E2)] border-2 border-dashed border-[color:var(--pa-inkline,#121212)] rounded-[var(--pa-r-card,2px)] p-6 flex flex-col md:flex-row md:items-center justify-between gap-4 text-[color:var(--pa-ink,#121212)]">
            <div className="min-w-0">
              <div className="flex items-center gap-2 mb-1 flex-wrap">
                <h3 className="font-medium text-xl font-sans">{testPlan.name} Plan</h3>
                <span className="text-[10px] font-mono uppercase tracking-wider bg-[color:var(--pa-panel,#121212)] text-white px-2 py-0.5 rounded-[1px]">Limited test offer</span>
              </div>
              <p className="text-sm font-sans">
                <span className="font-mono font-bold text-2xl mr-2">{formatInr(testPlan.price)}</span>
                one-time · {testPlan.minutes.toLocaleString('en-IN')} minutes, valid {PLAN_VALIDITY_DAYS} days · all premium (Enterprise) features and limits · 1 number from your own carrier account
              </p>
            </div>
            <button
              onClick={() => handlePurchase(testPlan.name, testPlan.price)}
              disabled={purchasingPlan === testPlan.name}
              className="py-3 px-6 bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono uppercase tracking-wider text-xs rounded-[var(--pa-r-btn,2px)] transition-colors whitespace-nowrap flex items-center justify-center gap-2 cursor-pointer font-medium"
            >
              {purchasingPlan === testPlan.name ? <Loader2 className="w-4 h-4 animate-spin" /> : `Purchase ${testPlan.name} Plan`}
            </button>
          </div>
        )}

        {/* Plan cards: every number comes from lib/plans.ts, which mirrors the server's PLAN_CONFIG. */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          {livePlans.map((plan) => {
            const featured = plan.key === 'growth';
            const features = [
              `${plan.minutes.toLocaleString('en-IN')} calling minutes, valid ${PLAN_VALIDITY_DAYS} days (one-time, no auto-renewal)`,
              'Use 1 +91 number from your own carrier account',
              plan.maxConcurrentCalls === 1 ? 'One call at a time' : `Up to ${plan.maxConcurrentCalls} simultaneous calls`,
              `${plan.kbDocuments.toLocaleString('en-IN')} knowledge-base documents`,
              `${plan.calendars} connected calendar${plan.calendars === 1 ? '' : 's'} · ${plan.bookingsPerMonth.toLocaleString('en-IN')} bookings / month`,
              'Prompt studio, visual flow builder & templates',
              'Batch campaigns, call recording & analytics',
            ];
            return (
              <div
                key={plan.key}
                data-testid={`plan-card-${plan.key}`}
                className={featured
                  ? 'bg-[color:var(--pa-card2,#DFDCD4)] border-2 border-[color:var(--pa-inkline,#121212)] rounded-[var(--pa-r-card,2px)] p-8 flex flex-col justify-between relative shadow-sm'
                  : 'bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 flex flex-col justify-between hover:border-[color:var(--pa-line2,#9C998F)] transition-colors'}
              >
                {featured && (
                  <div className="absolute -top-3 right-6 bg-[color:var(--pa-panel,#121212)] text-white text-[10px] font-mono font-bold px-3 py-1 rounded-[1px] uppercase tracking-wider">
                    Recommended
                  </div>
                )}
                <div>
                  <div className="flex items-center justify-between mb-2">
                    <h3 className="font-medium text-xl text-[color:var(--pa-ink,#121212)] font-sans">{plan.name} Plan</h3>
                    <span className="text-[10px] font-mono uppercase tracking-wider text-[color:var(--pa-body,#262523)] bg-[color:var(--pa-card2,#DFDCD4)] border border-[color:var(--pa-line,#CBC8BE)] px-2 py-0.5 rounded-[1px]">{plan.tag}</span>
                  </div>
                  <p className="text-xs text-[color:var(--pa-body,#262523)] mb-6 font-sans">{plan.description}</p>
                  <div className="mb-6">
                    <span className="text-4xl font-bold text-[color:var(--pa-ink,#121212)] font-mono">{formatInr(plan.price)}</span>
                    <span className="text-xs text-[color:var(--pa-body,#262523)] font-mono"> one-time</span>
                    <p className="text-xs font-mono font-medium text-[color:var(--pa-ink,#121212)] mt-1">
                      {plan.minutes.toLocaleString('en-IN')} minutes · ₹{effectiveRate(plan)}/min effective
                    </p>
                  </div>
                  <ul className="space-y-3 mb-8 text-xs text-[color:var(--pa-ink,#121212)] font-sans">
                    {features.map((feat) => (
                      <li key={feat} className="flex items-center gap-2.5">
                        <Check className="w-4 h-4 text-[color:var(--pa-ink,#121212)] flex-shrink-0" /> <span>{feat}</span>
                      </li>
                    ))}
                  </ul>
                </div>
                <button
                  onClick={() => handlePurchase(plan.name, plan.price)}
                  disabled={purchasingPlan === plan.name}
                  className="py-3 px-4 bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono uppercase tracking-wider text-xs rounded-[var(--pa-r-card,2px)] transition-colors w-full flex items-center justify-center gap-2 cursor-pointer font-medium"
                >
                  {purchasingPlan === plan.name ? <Loader2 className="w-4 h-4 animate-spin" /> : `Purchase ${plan.name} Plan`}
                </button>
              </div>
            );
          })}
        </div>

        <p className="mt-6 text-center text-xs text-[color:var(--pa-body,#262523)] font-sans">
          Prices in INR. Each plan is a one-time minute pack valid for {PLAN_VALIDITY_DAYS} days from purchase; unused minutes lapse at the end.
          Your plan ends when its minutes are used up or after {PLAN_VALIDITY_DAYS} days, whichever comes first. Buy any plan again to continue.
          Your phone number is released {NUMBER_RELEASE_GRACE_DAYS} days after your plan ends unless you buy a new plan.
          GST is shown on your invoice.
        </p>

        {/* Custom Enterprise Banner */}
        <div className="mt-12 bg-[color:var(--pa-card,#EBE9E2)] border border-[color:var(--pa-line,#CBC8BE)] rounded-[var(--pa-r-card,2px)] p-8 md:p-12 flex flex-col md:flex-row items-center justify-between text-[color:var(--pa-ink,#121212)]">
          <div className="mb-6 md:mb-0 md:mr-8 text-center md:text-left">
            <h3 className="text-2xl font-medium mb-2 font-sans tracking-tight text-[color:var(--pa-ink,#121212)]">
              Need a Custom Enterprise Contract or On-Premise Gateway?
            </h3>
            <p className="text-[color:var(--pa-body,#262523)] text-sm font-sans max-w-2xl leading-relaxed">
              For volume discounts above 30,000 minutes, custom telephony requirements, or custom SLA contracts, our solution engineers can build a tailored deployment package.
            </p>
          </div>
          <button 
            onClick={() => setPage ? setPage("contact") : window.location.href = "/contact"}
            className="py-3.5 px-8 bg-[color:var(--pa-solid,#121212)] hover:bg-[color:var(--pa-solid-hover,#000)] text-[color:var(--pa-on-solid,#fff)] font-mono uppercase tracking-wider text-xs rounded-[var(--pa-r-btn,2px)] transition-colors whitespace-nowrap cursor-pointer font-medium"
          >
            Contact Sales Team
          </button>
        </div>
      </section>

    </div>
  );
}
