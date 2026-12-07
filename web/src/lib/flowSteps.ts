/**
 * The steps of setting up a campaign, in order, as the creator sees them
 * before anything is asked of the wallet: create the campaign (with its
 * first part of gifts), add the other parts (large QR campaigns, see
 * sharedSplit.ts), sign the link-key message, register the links, done.
 *
 * The plan comes from what is left to do, so the same list serves a fresh
 * campaign and one whose setup stopped midway (a refused request, a reload):
 * steps already done on chain are shown done, and the run continues from the
 * first step that is not.
 */

export type StepKind = 'create' | 'topUp' | 'sign' | 'register' | 'done';

/** What a step asks of the wallet. */
export type WalletAsk = 'transaction' | 'signature' | null;

export type StepState = 'todo' | 'preparing' | 'wallet' | 'confirming' | 'done' | 'failed';

export interface FlowStep {
  /** Stable id: create, topUp-<i>, sign, register-<i>, done. */
  id: string;
  kind: StepKind;
  /** create / topUp: the gifts this transaction adds. */
  gifts?: number;
  /** topUp: which part (from 1) of how many. */
  part?: { i: number; of: number };
  /** register: the links (from 1) this transaction registers. */
  links?: { from: number; to: number };
  /** register: the campaign is a shared QR (one link). */
  qr?: boolean;
  state: StepState;
  error?: string;
  txHash?: string;
}

export interface FlowInput {
  /** The campaign is already on chain (its create step is done). */
  created: boolean;
  /** Gifts per transaction still to send: [first, …] for a new campaign (create, then top-ups); the missing parts for an existing one. */
  parts: number[];
  /** The link-key signature is not needed again in this session (master key at hand), or no link is left to make. */
  signed: boolean;
  /** Links still to register (0: registered). */
  links: number;
  /** Links per AddLinks transaction (coo.ts LINKS_PER_TX). */
  linksPerTx: number;
  /** A shared QR campaign (its one link is the QR). */
  shared: boolean;
}

/** The steps from what is left to do; steps already done are included as done when the campaign exists. */
export function planFlow(o: FlowInput): FlowStep[] {
  const steps: FlowStep[] = [];
  const topUps = o.created ? o.parts : o.parts.slice(1);
  steps.push({ id: 'create', kind: 'create', ...(o.created ? {} : { gifts: o.parts[0] ?? 0 }), state: o.created ? 'done' : 'todo' });
  topUps.forEach((gifts, i) => steps.push({ id: `topUp-${i}`, kind: 'topUp', gifts, part: { i: i + 1, of: topUps.length }, state: 'todo' }));
  if (o.links > 0) {
    steps.push({ id: 'sign', kind: 'sign', state: o.signed ? 'done' : 'todo' });
    for (let i = 0, from = 1; from <= o.links; i++, from += o.linksPerTx) {
      steps.push({ id: `register-${i}`, kind: 'register', links: { from, to: Math.min(o.links, from + o.linksPerTx - 1) }, ...(o.shared ? { qr: true } : {}), state: 'todo' });
    }
  }
  steps.push({ id: 'done', kind: 'done', state: o.links > 0 || topUps.length > 0 || !o.created ? 'todo' : 'done' });
  return steps;
}

export function walletAsk(kind: StepKind): WalletAsk {
  return kind === 'sign' ? 'signature' : kind === 'done' ? null : 'transaction';
}

/** How many times the wallet will be asked for the steps not done yet. */
export function walletApprovals(steps: FlowStep[]): number {
  return steps.filter((s) => s.state !== 'done' && walletAsk(s.kind) !== null).length;
}

/** The live state of steps (from a run) laid over the plan. */
export function withLive(steps: FlowStep[], live: Record<string, Partial<FlowStep>>): FlowStep[] {
  return steps.map((s) => (live[s.id] ? { ...s, ...live[s.id] } : s));
}

/** The step to run or resume: the first one not done (null when all are). */
export function currentStep(steps: FlowStep[]): FlowStep | null {
  return steps.find((s) => s.state !== 'done' && s.kind !== 'done') ?? null;
}

/** Applies a state change to one step; a step that fails keeps its error, one that restarts drops it. */
export function setStep(live: Record<string, Partial<FlowStep>>, id: string, state: StepState, extra: Partial<FlowStep> = {}): Record<string, Partial<FlowStep>> {
  const prev = live[id] ?? {};
  const next: Partial<FlowStep> = { ...prev, ...extra, state };
  if (state !== 'failed') delete next.error;
  return { ...live, [id]: next };
}
