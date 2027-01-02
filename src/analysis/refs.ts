import type { Finding, Severity } from "./types.js";

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function useCaseRef(id: string, variant?: string): string {
  return variant === undefined ? `use_case:${id}` : `use_case:${id}#${variant}`;
}

export function stateRef(subject: string, property: string): string {
  return `state:${subject}.${property}`;
}

export function ownerOf(ref: string): string {
  const owner = ref.split(/[/#]/, 1)[0]!;
  const dot = owner.indexOf(".");
  return dot >= 0 && !owner.slice(0, dot).includes(":") ? `screen:${owner.slice(0, dot)}` : owner;
}

export function findingId(check: string, refs: string[]): string {
  const escaped = refs.map((ref) => ref.replaceAll("%", "%25").replaceAll("|", "%7C"));
  return [check, ...escaped].join("|");
}

const severityOrder: Record<Severity, number> = { inconsistency: 0, gap: 1, hint: 2 };

export function compareFindings(a: Finding, b: Finding): number {
  return (
    severityOrder[a.severity] - severityOrder[b.severity] ||
    Number(!!b.on_journey) - Number(!!a.on_journey) ||
    compareText(a.check, b.check) ||
    compareText(a.id, b.id)
  );
}
