/**
 * Rules for a config transaction's actions, compared with the multisig's current settings. Every
 * change that weakens who must agree, or how long members have to react, is critical.
 */
import * as multisig from "@sqds/multisig";
import type { Source } from "../coingecko/parse.ts";
import type { MultisigInfo } from "./load.ts";
import { short } from "./format.ts";
import type { Fact, Finding, FindingKind, Severity } from "./types.ts";

type ConfigAction = multisig.generated.ConfigAction;
const { Permission, Permissions } = multisig.types;

export type ConfigContext = { proposalIndex: bigint; current: MultisigInfo; txSource: Source };

export function configFindings(actions: ConfigAction[], ctx: ConfigContext): Finding[] {
  return actions.map((action) => actionFinding(action, ctx));
}

function actionFinding(action: ConfigAction, ctx: ConfigContext): Finding {
  const tx = (label: string, value: string): Fact => ({ label, value, source: ctx.txSource });
  const now = (label: string, value: string): Fact => ({
    label,
    value,
    source: ctx.current.source,
  });
  const finding = (
    severity: Severity,
    kind: FindingKind,
    message: string,
    facts: Fact[],
  ): Finding => ({
    proposalIndex: ctx.proposalIndex,
    severity,
    kind,
    message,
    facts,
  });
  const { threshold, timeLock } = ctx.current;
  // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
  switch (action.__kind) {
    case "AddMember": {
      const { key, permissions } = action.newMember;
      const names = permissionNames(permissions);
      const facts = [
        tx("new member", key.toBase58()),
        tx("permissions", names.join(", ") || "none"),
      ];
      return canMoveFunds(permissions)
        ? finding(
            "critical",
            "member_added_with_vote_or_execute",
            `adds member ${short(key)} with ${names.join(", ")}`,
            facts,
          )
        : finding(
            "info",
            "member_added",
            `adds member ${short(key)} with ${names.join(", ") || "no permissions"}`,
            facts,
          );
    }
    case "RemoveMember":
      return finding(
        "medium",
        "member_removed",
        `removes member ${short(action.oldMember)}: fewer independent signers`,
        [tx("removed member", action.oldMember.toBase58())],
      );
    case "ChangeThreshold": {
      const facts = [
        now("current threshold", String(threshold)),
        tx("new threshold", String(action.newThreshold)),
      ];
      if (action.newThreshold < threshold) {
        return finding(
          "critical",
          "threshold_lowered",
          `lowers the threshold from ${threshold} to ${action.newThreshold}`,
          facts,
        );
      }
      if (action.newThreshold === threshold) {
        return finding("info", "threshold_unchanged", `keeps the threshold at ${threshold}`, facts);
      }
      return finding(
        "medium",
        "threshold_raised",
        `raises the threshold from ${threshold} to ${action.newThreshold}: too high can lock the treasury`,
        facts,
      );
    }
    case "SetTimeLock": {
      const facts = [
        now("current time lock (s)", String(timeLock)),
        tx("new time lock (s)", String(action.newTimeLock)),
      ];
      if (action.newTimeLock < timeLock) {
        return finding(
          "critical",
          "time_lock_reduced",
          `reduces the time lock from ${timeLock} s to ${action.newTimeLock} s`,
          facts,
        );
      }
      if (action.newTimeLock === timeLock) {
        return finding(
          "info",
          "time_lock_unchanged",
          `keeps the time lock at ${timeLock} s`,
          facts,
        );
      }
      return finding(
        "medium",
        "time_lock_increased",
        `raises the time lock from ${timeLock} s to ${action.newTimeLock} s: too long delays every payment`,
        facts,
      );
    }
    case "AddSpendingLimit": {
      const amount = action.amount.toString();
      const period = multisig.generated.Period[action.period] ?? String(action.period);
      return finding(
        "critical",
        "spending_limit_added",
        `adds a spending limit on vault ${action.vaultIndex}: ${amount} base units of ${short(action.mint)} per ${period}, ${action.members.length} member(s) can spend it without a vote`,
        [
          tx("vault index", String(action.vaultIndex)),
          tx("mint", action.mint.toBase58()),
          tx("amount per period (base units)", amount),
          tx("period", String(period)),
          tx("spending members", action.members.map((m) => m.toBase58()).join(", ")),
          tx("destinations", action.destinations.map((d) => d.toBase58()).join(", ") || "any"),
        ],
      );
    }
    case "RemoveSpendingLimit":
      return finding(
        "info",
        "spending_limit_removed",
        `removes spending limit ${short(action.spendingLimit)}`,
        [tx("spending limit", action.spendingLimit.toBase58())],
      );
    case "SetRentCollector": {
      const next = action.newRentCollector?.toBase58() ?? "none";
      return finding(
        "critical",
        "rent_collector_changed",
        `changes the rent collector to ${next === "none" ? "none" : short(next)}`,
        [tx("new rent collector", next)],
      );
    }
    default: {
      // A variant this SDK version doesn't know: never pass it silently.
      // oxlint-disable-next-line no-underscore-dangle -- SDK discriminant field
      const kind = String((action as { __kind?: unknown }).__kind);
      return finding(
        "high",
        "unknown_config_action",
        `unknown config action ${kind}; review it by hand`,
        [tx("action", kind)],
      );
    }
  }
}

function canMoveFunds(permissions: multisig.generated.Permissions): boolean {
  return (
    Permissions.has(permissions, Permission.Vote) ||
    Permissions.has(permissions, Permission.Execute)
  );
}

function permissionNames(permissions: multisig.generated.Permissions): string[] {
  return (["Initiate", "Vote", "Execute"] as const).filter((name) =>
    Permissions.has(permissions, Permission[name]),
  );
}
