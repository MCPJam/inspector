import { checkProperty, type Draw } from "@mcpjam/testing/property";
import { act, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  isFreeTierOnly,
  isOutOfCredits,
  normalizeBalance,
  useCreditBalance,
  useOutOfCredits,
  useOutOfCreditsReason,
} from "@/hooks/useCreditBalance";
import { useMCPJamLimitDialogStore } from "@/stores/mcpjam-limit-dialog-store";

const reply = vi.hoisted(() => ({
  balance: undefined as unknown,
  /** A balance for each organization, where a rule needs more than one. */
  byOrganization: null as Record<string, unknown> | null,
  asked: undefined as unknown,
  convex: { isAuthenticated: true, isLoading: false },
  workos: { user: { id: "user-1" } as { id: string } | null, isLoading: false },
}));

vi.mock("convex/react", () => ({ useConvexAuth: () => reply.convex }));
vi.mock("@workos-inc/authkit-react", () => ({ useAuth: () => reply.workos }));
vi.mock("@/hooks/use-soft-query", () => ({
  useSoftQuery: (name: string, args: unknown) => {
    reply.asked = [name, args];
    if (args === "skip") return { data: undefined };
    const { organizationId } = args as { organizationId?: string };
    return {
      data: reply.byOrganization
        ? reply.byOrganization[organizationId ?? ""]
        : reply.balance,
    };
  },
}));

const MODELS = ["daily", "monthly_per_seat", "monthly_flat"] as const;
const ODD = [undefined, null, "15", NaN, Infinity, {}, true];

/** The buckets, and which of them each plan may spend from. */
const spendable = {
  daily: ["freeDailyCreditsRemaining", "paidCreditsRemaining"],
  monthly_per_seat: ["monthlyAllowanceRemaining", "paidCreditsRemaining"],
  monthly_flat: ["monthlyAllowanceRemaining", "paidCreditsRemaining"],
} as const;
const BUCKETS = [
  "freeDailyCreditsRemaining",
  "monthlyAllowanceRemaining",
  "paidCreditsRemaining",
] as const;

describe("running out of credits", () => {
  const outMatches = (amounts: readonly (number | undefined)[]) => {
    return (draw: Draw) => {
      const billingModel = draw.pick(MODELS);
      const left: Record<string, number | undefined> = {};
      for (const bucket of BUCKETS) left[bucket] = draw.pick(amounts);
      const out = isOutOfCredits(normalizeBalance({ billingModel, ...left }));
      draw.note(`${billingModel} ${JSON.stringify(left)} out: ${out}`);
      const isEmpty = spendable[billingModel].every((bucket) => {
        const amount = left[bucket];
        return amount !== undefined && amount <= 0;
      });
      draw.saw(isEmpty ? "empty" : "not empty");
      if (out !== isEmpty) return `out is ${isEmpty}`;
    };
  };

  it("means every bucket the plan can spend is empty", async () => {
    const report = await checkProperty(outMatches([0, -40, 1, 500]), {
      everyCase: true,
      maxCases: 200,
    });
    expect(report.cases).toBe(3 * 4 ** 3);
    expect(report.saw.empty).toBeGreaterThan(40);
    expect(report.saw["not empty"]).toBeGreaterThan(40);
  });

  // PP-447: an amount the server left out is read as 0 today.
  it.fails("is not concluded from an amount the server left out", async () => {
    await checkProperty(outMatches([0, undefined, 1]), {
      everyCase: true,
      maxCases: 100,
    });
  });

  it("never happens before a contract's end date, or without a balance", () => {
    const until = (at: number) =>
      isOutOfCredits(
        normalizeBalance({
          unlimitedCreditsUntil: at,
          paidCreditsRemaining: 0,
          freeDailyCreditsRemaining: 0,
        }),
      );
    expect(until(Date.now() + 60_000)).toBe(false);
    expect(until(Date.now() - 60_000)).toBe(true);
    expect(isOutOfCredits(undefined)).toBe(false);
  });
});

const NUMBERS = [
  "paidCreditsRemaining",
  "outstandingDeficitCredits",
  "rolloverCreditsRemaining",
  "rolloverCapCredits",
  "freeDailyResetAt",
  "freeDailyCreditsRemaining",
  "freeDailyCreditsTotal",
  "monthlyAllowanceTotal",
  "monthlyAllowanceRemaining",
  "monthlyResetAt",
  "voiceSecondsRemaining",
  "unlimitedCreditsUntil",
  "platformFreeBudgetResetAt",
] as const;
const FLAGS = [
  "hasPurchaseHistory",
  "walletLocked",
  "platformPaidFallback",
  "platformFreeBudgetExhausted",
  "topUpEligible",
] as const;

describe("reading a balance from the server", () => {
  it("keeps every usable value and never turns an odd one into a number", async () => {
    await checkProperty(
      (draw) => {
        const raw: Record<string, unknown> = {
          billingModel: draw.pick([...MODELS, "future", undefined]),
          freeDailyPercentUsed: draw.pick([50, 0, 100, 101, -1, ...ODD]),
        };
        for (const key of NUMBERS) raw[key] = draw.pick([0, 700, -3, ...ODD]);
        for (const key of FLAGS) raw[key] = draw.pick([false, true, 1, "yes"]);
        const read: Record<string, unknown> = { ...normalizeBalance(raw)! };

        for (const key of NUMBERS) {
          draw.note(`${key}: ${String(raw[key])} read as ${String(read[key])}`);
          if (typeof raw[key] === "number" && Number.isFinite(raw[key])) {
            if (read[key] !== raw[key]) return `${key} is kept`;
          } else if (read[key]) return `an odd ${key} is no amount`;
        }
        for (const key of FLAGS) {
          if ((read[key] === true) !== (raw[key] === true)) {
            return `${key} is on only when the server says so`;
          }
        }
        const used = raw.freeDailyPercentUsed;
        const whole = typeof used === "number" && Number.isFinite(used);
        const percent = whole ? Math.min(100, Math.max(0, used)) : 0;
        if (read.freeDailyPercentUsed !== percent)
          return "a percent is 0 to 100";
        const known = MODELS.some((model) => model === raw.billingModel);
        if (read.billingModel !== (known ? raw.billingModel : "daily")) {
          return "an unknown plan reads as daily";
        }
      },
      { runs: 5_000, seed: 1 },
    );
  });

  // The screens hide a line for a value they were not sent. A 0 would show it.
  it("tells a missing value from a real zero", () => {
    const missing = normalizeBalance({})!;
    for (const key of [
      "outstandingDeficitCredits",
      "rolloverCreditsRemaining",
      "rolloverCapCredits",
      "monthlyAllowanceTotal",
      "monthlyAllowanceRemaining",
      "voiceSecondsRemaining",
      "topUpEligible",
    ] as const) {
      expect(missing[key], key).toBeUndefined();
      expect(normalizeBalance({ [key]: 0 })![key], key).toBe(
        key === "topUpEligible" ? undefined : 0,
      );
    }
    // No cap is null, which is not the same as a cap the server left out.
    expect(normalizeBalance({ rolloverCapCredits: null })).toMatchObject({
      rolloverCapCredits: null,
    });
    for (const nothing of [undefined, null, "", 0, "balance"]) {
      expect(normalizeBalance(nothing)).toBeUndefined();
    }
  });

  // PP-447: these two are read as 0 today, which locks the models.
  it.fails.each(["paidCreditsRemaining", "freeDailyCreditsRemaining"] as const)(
    "tells a missing %s from a real zero",
    (key) => {
      expect(normalizeBalance({ [key]: 0 })![key]).toBe(0);
      expect(normalizeBalance({})![key]).toBeUndefined();
    },
  );
});

describe("whose balance is read", () => {
  const signedIn = { ...reply.convex };
  const user = reply.workos;
  afterEach(() => {
    reply.convex = signedIn;
    reply.workos = user;
    reply.balance = undefined;
  });

  it("is the chosen organization's, or a guest's when guests are asked for", async () => {
    const report = await checkProperty(
      (draw) => {
        const flag = () => draw.pick([false, true]);
        const isGuest = flag();
        reply.convex = { isAuthenticated: flag(), isLoading: flag() };
        reply.workos = {
          user: isGuest ? null : { id: "user-1" },
          isLoading: flag(),
        };
        reply.balance = draw.pick([undefined, { paidCreditsRemaining: 9 }]);
        const options = {
          organizationId: draw.pick([undefined, null, "org-1"]),
          includeGuests: draw.pick([undefined, false, true]),
          enabled: flag(),
        };
        const view = renderHook(() => useCreditBalance(options));
        const { balance, isLoading } = view.result.current;
        view.unmount();
        draw.note(JSON.stringify([reply.convex, reply.workos, options]));
        draw.note(`asked ${JSON.stringify(reply.asked)}, loading ${isLoading}`);

        const settled = !reply.convex.isLoading && !reply.workos.isLoading;
        const reads =
          options.enabled &&
          settled &&
          reply.convex.isAuthenticated &&
          (isGuest
            ? options.includeGuests === true
            : options.organizationId === "org-1");
        const args = options.organizationId ? { organizationId: "org-1" } : {};
        const want = ["billing:getCreditBalance", reads ? args : "skip"];
        if (JSON.stringify(reply.asked) !== JSON.stringify(want)) {
          return `asks for ${JSON.stringify(want)}`;
        }
        if (
          balance?.paidCreditsRemaining !==
          (reads && reply.balance ? 9 : undefined)
        ) {
          return "shows the balance that was read";
        }
        // A skeleton that never ends is as wrong as a zero that flashes by.
        const waits = !settled || (reads && !reply.balance);
        if (isLoading !== (options.enabled && waits)) {
          return "loads only while an answer is on its way";
        }
        if (reads) draw.saw("read");
      },
      { everyCase: true, maxCases: 600 },
    );
    expect(report.saw.read).toBeGreaterThan(5);
  });

  it("is free tier only for a guest on the daily plan who never paid", async () => {
    await checkProperty(
      (draw) => {
        const billingModel = draw.pick(MODELS);
        const paidCreditsRemaining = draw.pick([0, -4, 1, 50]);
        const isSignedIn = draw.pick([false, true]);
        const platformPaidFallback = draw.pick([false, true]);
        const raw = {
          billingModel,
          paidCreditsRemaining,
          platformPaidFallback,
        };
        const only = isFreeTierOnly(normalizeBalance(raw), isSignedIn);
        draw.note(`${JSON.stringify(raw)} signed in: ${isSignedIn} ${only}`);
        const want =
          !isSignedIn &&
          !platformPaidFallback &&
          billingModel === "daily" &&
          paidCreditsRemaining <= 0;
        if (only !== want) return `free tier only is ${want}`;
      },
      { everyCase: true, maxCases: 50 },
    );
    expect(isFreeTierOnly(undefined, false)).toBe(false);
  });

  it("gives a reason with the plan's own reset, and only when out", () => {
    const later = Date.now() + 3 * 3_600_000 + 60_000;
    const reason = (balance: unknown) => {
      reply.balance = balance;
      const view = renderHook(() => useOutOfCreditsReason("org-1"));
      view.unmount();
      return view.result.current;
    };
    const none = {
      freeDailyCreditsRemaining: 0,
      monthlyAllowanceRemaining: 0,
      paidCreditsRemaining: 0,
      freeDailyResetAt: later,
    };
    const daily = { ...none, billingModel: "daily" };
    expect(reason({ ...daily, freeDailyCreditsRemaining: 1 })).toBeNull();
    expect(reason(daily)).toMatch(/^Out of MCPJam credits · .*3h/);
    for (const billingModel of ["monthly_per_seat", "monthly_flat"]) {
      const text = reason({ ...none, billingModel });
      expect(text).toMatch(/^Out of MCPJam credits · /);
      expect(text).not.toMatch(/3h/);
    }
  });
});

describe("which organization is locked, whatever happens in which order", () => {
  const store = useMCPJamLimitDialogStore;
  const start = store.getState();
  afterEach(() => {
    act(() => store.setState(start, true));
    reply.byOrganization = null;
    localStorage.clear();
  });

  const ORGANIZATIONS = ["org-a", "org-b"] as const;
  const amounts = (left: number) => ({
    billingModel: "daily",
    paidCreditsRemaining: 0,
    freeDailyCreditsRemaining: left,
  });
  /** What the server last said. "no answer" is a load or a failed one. */
  const ANSWERS = {
    funded: () => amounts(7),
    empty: () => amounts(0),
    "no answer": () => undefined,
  } as const;
  const BALANCE_STEPS = ORGANIZATIONS.flatMap((organization) =>
    (["funded", "empty", "no answer"] as const).map((answer) => ({
      kind: "balance" as const,
      organization,
      answer,
    })),
  );
  const STEPS = [
    ...BALANCE_STEPS,
    { kind: "switch organization" },
    { kind: "back from checkout" },
  ] as const;
  const SHORTFALL = { requiredCredits: 25, admissibleCredits: 7 };
  const REFUSALS = [
    { kind: "refused", input: { organizationId: "org-a" } },
    { kind: "refused", input: { organizationId: "org-b" } },
    // The daily limit on starting computers arrives like this too.
    { kind: "refused", input: undefined },
    {
      kind: "refused",
      input: { organizationId: "org-a", shortfall: SHORTFALL },
    },
  ] as const;

  /** Locked exactly while the open organization's loaded balance is zero. */
  const lockIsTheBalance =
    (steps: readonly ((typeof STEPS)[number] | (typeof REFUSALS)[number])[]) =>
    (draw: Draw) => {
      act(() => store.setState(start, true));
      const answers = { "org-a": "funded", "org-b": "funded" } as Record<
        (typeof ORGANIZATIONS)[number],
        keyof typeof ANSWERS
      >;
      reply.byOrganization = { "org-a": amounts(7), "org-b": amounts(7) };
      let open: (typeof ORGANIZATIONS)[number] = "org-a";
      // Another tab, or a study someone else pays for, leaves this behind.
      localStorage.setItem(
        "active-organization-id:user-1",
        draw.pick(ORGANIZATIONS),
      );
      const view = renderHook(({ id }) => useOutOfCredits(id), {
        initialProps: { id: open as string },
      });
      try {
        for (let at = 0; at < 3; at++) {
          const step = draw.pick(steps);
          act(() => {
            if (step.kind === "balance") {
              answers[step.organization] = step.answer;
              reply.byOrganization = {
                ...reply.byOrganization,
                [step.organization]: ANSWERS[step.answer](),
              };
            }
            if (step.kind === "switch organization") {
              open = open === "org-a" ? "org-b" : "org-a";
            }
            if (step.kind === "back from checkout") {
              store.getState().clearOutOfCreditsHit();
            }
            if (step.kind === "refused") {
              store.getState().notifyLimitHit(step.input);
            }
          });
          view.rerender({ id: open });
          const locked = view.result.current;
          draw.note(`${JSON.stringify(step)}: ${open} locked: ${locked}`);
          const isEmpty = answers[open] === "empty";
          draw.saw(isEmpty ? "empty" : answers[open]);
          if (locked !== isEmpty) return `${open} locked is ${isEmpty}`;
        }
      } finally {
        view.unmount();
      }
    };

  it("is the one whose own balance is zero", async () => {
    const report = await checkProperty(lockIsTheBalance(STEPS), {
      everyCase: true,
      maxCases: 2 * STEPS.length ** 3,
    });
    expect(report.cases).toBe(2 * 8 ** 3);
    for (const answer of Object.keys(ANSWERS)) {
      expect(report.saw[answer], answer).toBeGreaterThan(100);
    }
  });

  // PP-447: today a refused send also locks, sometimes the wrong organization.
  it.fails("is never decided by a refused send", async () => {
    await checkProperty(lockIsTheBalance([...STEPS, ...REFUSALS]), {
      everyCase: true,
      maxCases: 2 * 12 ** 3,
    });
  });
});

describe("the daily reset in a tab left open", () => {
  afterEach(() => {
    vi.useRealTimers();
    reply.balance = undefined;
  });

  /** The server sends nothing new when the day turns. */
  const lockedAfter = (minutes: number) => {
    vi.useFakeTimers();
    reply.balance = {
      billingModel: "daily",
      paidCreditsRemaining: 0,
      freeDailyCreditsRemaining: 0,
      freeDailyCreditsTotal: 200,
      freeDailyResetAt: Date.now() + 60 * 60_000,
    };
    const view = renderHook(() => useOutOfCredits("org-1"));
    act(() => vi.advanceTimersByTime(minutes * 60_000));
    const locked = view.result.current;
    view.unmount();
    return locked;
  };

  it("keeps the lock until then", () => {
    expect(lockedAfter(0)).toBe(true);
    expect(lockedAfter(59)).toBe(true);
  });

  // PP-447: today the lock stays until a reload or another change.
  it.fails("ends the lock", () => {
    expect(lockedAfter(61)).toBe(false);
  });
});

describe("a refusal and a balance that arrive in any order", () => {
  const store = useMCPJamLimitDialogStore;
  const start = store.getState();
  afterEach(() => {
    act(() => store.setState(start, true));
    reply.balance = undefined;
  });

  const funded = { freeDailyCreditsRemaining: 7 };
  const empty = { freeDailyCreditsRemaining: 0 };
  const STEPS = [
    "balance funded",
    "balance empty",
    "refused here",
    "refused, no organization named",
    "refused in another organization",
    "back from checkout",
  ] as const;

  const lockFollows = (draw: Draw) => {
    act(() => store.setState(start, true));
    reply.byOrganization = null;
    reply.balance = funded;
    const view = renderHook(() => useOutOfCredits("org-here"));
    /** Refused here since credits were last known to be back. */
    let refused = false;
    let sawEmpty = false;
    try {
      for (let at = 0; at < 4; at++) {
        const step = draw.pick(STEPS);
        act(() => {
          const { notifyLimitHit, clearOutOfCreditsHit } = store.getState();
          if (step === "balance funded") reply.balance = { ...funded };
          if (step === "balance empty") reply.balance = { ...empty };
          if (step === "refused here") {
            notifyLimitHit({ organizationId: "org-here" });
          }
          if (step === "refused, no organization named") notifyLimitHit();
          if (step === "refused in another organization") {
            notifyLimitHit({ organizationId: "org-there" });
          }
          if (step === "back from checkout") clearOutOfCreditsHit();
        });
        view.rerender();
        if (step === "balance empty") sawEmpty = true;
        if (step.startsWith("refused") && !step.includes("another")) {
          refused = true;
        }
        if (step === "back from checkout") refused = false;
        // The balance has caught up with every refusal so far.
        if (sawEmpty) refused = false;
        if (step === "balance funded") sawEmpty = false;

        const locked = view.result.current;
        draw.note(`${step}, then ${locked ? "locked" : "usable"}`);
        const isEmpty = reply.balance !== funded && sawEmpty;
        if (isEmpty && !locked) return "an empty balance locks";
        if (!isEmpty && refused) {
          draw.saw("refused before the balance caught up");
          // One slot holds the latest refusal, so another organization's
          // refusal can take the place of this one.
          if (step === "refused in another organization") return;
          if (!locked) return "a refusal locks at once";
        }
        if (!isEmpty && !refused) {
          if (step === "balance funded") draw.saw("credits came back");
          if (locked) return "credits that came back unlock";
        }
      }
    } finally {
      view.unmount();
    }
  };

  it("locks at once, and never outlasts credits that came back", async () => {
    const report = await checkProperty(lockFollows, {
      everyCase: true,
      maxCases: 6 ** 4,
    });
    expect(report.saw["refused before the balance caught up"]).toBeGreaterThan(
      300,
    );
    expect(report.saw["credits came back"]).toBeGreaterThan(200);
  });
});
