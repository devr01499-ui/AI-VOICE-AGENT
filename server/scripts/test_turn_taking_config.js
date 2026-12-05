#!/usr/bin/env node
require('./lib/testDbGuard.cjs'); // MUST stay first: blocks any non-test database
/**
 * Claritiy Voice — Turn-Taking Configuration Verification Suite (Task T4)
 *
 * Verifies:
 *  1. Defaults: responsivenessMs=500, prefixPaddingMs=200, proactiveAudio=true
 *     (owner report 2026-12-06: 200 ms / 20 ms cut callers off and let background noise interrupt)
 *  2. Clamping: responsivenessMs clamped to [400, 1500], prefixPaddingMs clamped to [100, 400]
 *  3. Omission of proactivity block when proactiveAudio is false
 */

const { resolveTurnTakingConfig } = require('../dist/providers/gemini/GeminiLiveProvider.js');

let failures = 0;

function assert(condition, message) {
  if (!condition) {
    console.error(`❌ FAIL: ${message}`);
    failures++;
  } else {
    console.log(`✅ PASS: ${message}`);
  }
}

console.log('================================================================');
console.log('TASK T4: TURN-TAKING KNOBS & PROACTIVITY CONFIG VERIFICATION');
console.log('================================================================');

// ── Test 1: Default Behavior ────────────────────────────────────────────────
console.log('\n--- Test 1: Default Speech Settings Fallback ---');
const defaults = resolveTurnTakingConfig();
console.log('Resolved defaults:', JSON.stringify(defaults));
assert(defaults.responsivenessMs === 500, `Default responsivenessMs must be 500 (got ${defaults.responsivenessMs})`);
assert(defaults.prefixPaddingMs === 200, `Default prefixPaddingMs must be 200 (got ${defaults.prefixPaddingMs})`);
assert(defaults.proactiveAudio === true, `Default proactiveAudio must be true (got ${defaults.proactiveAudio})`);

// ── Test 2: Custom Values Within Safe Range ─────────────────────────────────
console.log('\n--- Test 2: Custom In-Range Configuration ---');
const custom = resolveTurnTakingConfig({
  responsivenessMs: 750,
  prefixPaddingMs: 250,
  proactiveAudio: false,
});
console.log('Custom config:', JSON.stringify(custom));
assert(custom.responsivenessMs === 750, `Custom responsivenessMs preserved (expected 750, got ${custom.responsivenessMs})`);
assert(custom.prefixPaddingMs === 250, `Custom prefixPaddingMs preserved (expected 250, got ${custom.prefixPaddingMs})`);
// The editor used to save 300 ms on every agent: it is raised to the 400 ms floor.
assert(resolveTurnTakingConfig({ responsivenessMs: 300 }).responsivenessMs === 400, 'An old 300 ms setting is raised to 400 ms');
assert(custom.proactiveAudio === false, `Custom proactiveAudio preserved (expected false, got ${custom.proactiveAudio})`);

// ── Test 3: Value Clamping ──────────────────────────────────────────────────
console.log('\n--- Test 3: Clamping Below and Above Boundaries ---');
const underflow = resolveTurnTakingConfig({
  responsivenessMs: 25,     // Under min 400
  prefixPaddingMs: -50,     // Under min 100
});
assert(underflow.responsivenessMs === 400, `Responsiveness under min 400 must clamp to 400 (got ${underflow.responsivenessMs})`);
assert(underflow.prefixPaddingMs === 100, `Prefix padding under min 100 must clamp to 100 (got ${underflow.prefixPaddingMs})`);

const overflow = resolveTurnTakingConfig({
  responsivenessMs: 5000,   // Over max 1500
  prefixPaddingMs: 900,     // Over max 400
});
assert(overflow.responsivenessMs === 1500, `Responsiveness over max 1500 must clamp to 1500 (got ${overflow.responsivenessMs})`);
assert(overflow.prefixPaddingMs === 400, `Prefix padding over max 400 must clamp to 400 (got ${overflow.prefixPaddingMs})`);

// ── Test 4: Wire Message Construction Behavior ──────────────────────────────
console.log('\n--- Test 4: Wire RealtimeInputConfig Proactivity Omission ---');
function buildMockRealtimeInputConfig(cfg) {
  return {
    automaticActivityDetection: {
      disabled: false,
      startOfSpeechSensitivity: 'START_SENSITIVITY_HIGH',
      endOfSpeechSensitivity: 'END_SENSITIVITY_HIGH',
      prefixPaddingMs: cfg.prefixPaddingMs,
      silenceDurationMs: cfg.responsivenessMs,
    },
    activityHandling: 'START_OF_ACTIVITY_INTERRUPTS',
    turnCoverage: 'TURN_INCLUDES_ALL_INPUT',
    ...(cfg.proactiveAudio ? { proactivity: { proactiveAudio: true } } : {}),
  };
}

const activeProactivity = buildMockRealtimeInputConfig(resolveTurnTakingConfig({ proactiveAudio: true }));
assert(activeProactivity.proactivity?.proactiveAudio === true, 'Proactivity block must be present when proactiveAudio is true');

const disabledProactivity = buildMockRealtimeInputConfig(resolveTurnTakingConfig({ proactiveAudio: false }));
assert(disabledProactivity.proactivity === undefined, 'Proactivity block must be omitted when proactiveAudio is false');

console.log('\n================================================================');
if (failures === 0) {
  console.log('🎉 ALL TURN-TAKING CONFIG TESTS PASSED WITH ZERO FAILURES');
  console.log('================================================================\n');
  process.exit(0);
} else {
  console.error(`💥 ${failures} TURN-TAKING CONFIG TEST(S) FAILED`);
  console.log('================================================================\n');
  process.exit(1);
}
