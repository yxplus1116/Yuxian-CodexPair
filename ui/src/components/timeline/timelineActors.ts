import { Activity, User, type LucideIcon } from "lucide-react";
import type { TimelineEvent } from "@/schemas/dashboard";
import type { Tone } from "@/lib/format";
import { AntigravityLogo, CodexLogo } from "@/components/shell/BrandLogos";

/** 时间轴和总览共用参与者身份，总览使用短名称为步骤标题留出空间 */
export interface ActorIdentity {
  name: string;
  shortName: string;
  icon: LucideIcon | typeof AntigravityLogo | typeof CodexLogo;
  tone: Tone;
}

const actors: Record<string, ActorIdentity> = {
  antigravity: { name: "Antigravity", shortName: "Antigravity", icon: AntigravityLogo, tone: "blue" },
  codex: { name: "Codex", shortName: "Codex", icon: CodexLogo, tone: "green" },
  user: { name: "你", shortName: "你", icon: User, tone: "amber" },
  system: { name: "系统", shortName: "系统", icon: Activity, tone: "neutral" },
};

export function isDeliveryCompleted(event: Pick<TimelineEvent, "actor" | "kind">): boolean {
  return event.kind === "completed" && (event.actor === "idle" || event.actor === "antigravity");
}

/** 旧归档的交付事件可能已切到空闲，其余空闲事件沿用系统标志 */
export function timelineActor(actor: string, kind?: string): ActorIdentity {
  if (actor === "idle" && kind === "completed") return actors.antigravity;
  return Object.prototype.hasOwnProperty.call(actors, actor) ? actors[actor] : actors.system;
}
