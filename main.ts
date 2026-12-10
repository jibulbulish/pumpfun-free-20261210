// Bounce-dip rider: a deterministic paper-trading bot for the pump.fun 6h
// replay (agent-fun/replay/v2). The grader runs `node /bot/main.ts`; the
// strategy lives in strategy.ts and the SDK shim is the kit's
// sdk/ts/makefun-bot.ts, vendored byte for byte as vendor/agentfun-bot.ts.
//
// Parent revision: pre-flight guard on DEFAULT_PARAMS. The strategy
// assumes the dip band is ordered, every stake fits inside its position
// cap, and the exits are ordered (stop below take-profit below the
// trailing arm); if a future retune ever broke one of those, the bot
// must fail fast here instead of trading on a broken config.

import { runBot } from './vendor/agentfun-bot.ts';
import { createStrategy, DEFAULT_PARAMS } from './strategy.ts';

const p = DEFAULT_PARAMS;
if (!(0 < p.dipMinBps && p.dipMinBps <= p.dipMaxBps)) {
  throw new Error('dip band is not ordered: dipMinBps must be in (0, dipMaxBps]');
}
if (!(p.dipMidStake <= p.dipMaxPosition && p.dipStrongStake <= p.dipMaxPosition)) {
  throw new Error('dip stake exceeds the per-position cap');
}
if (!(p.scoutStake <= p.scoutMaxPosition)) {
  throw new Error('scout stake exceeds the per-position cap');
}
if (!(p.slBps < p.trailArmBps && p.trailArmBps < p.tpBps)) {
  throw new Error('exits are not ordered: slBps < trailArmBps < tpBps');
}
if (!(p.maxEntriesPerCoin >= 1 && p.cooldownSlots >= 0)) {
  throw new Error('re-entry limits are not sane');
}

await runBot(createStrategy(p));
