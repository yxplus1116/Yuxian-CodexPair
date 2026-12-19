import { Activity, User, type LucideIcon } from "lucide-react";
import type { Tone } from "../utils/format";
import { AntigravityLogo, CodexLogo } from "./BrandLogos";

/** 时间轴和总览共用参与者身份，总览使用短名称为步骤标题留出空间 */
interface ActorIdentity {
  name: string;
  shortName: string;
  icon: LucideIcon | typeof AntigravityLogo | typeof CodexLogo;
  tone: Tone;
}

const actors: Record<string, ActorIdentity> = {
  antigravity: { name: "Antigravity", shortName: "Antigravity", icon: AntigravityLogo, tone: "blue" },
  codex: { name: "Codex CLI", shortName: "Codex", icon: CodexLogo, tone: "green" },
  user: { name: "你", shortName: "你", icon: User, tone: "amber" },
  system: { name: "系统", shortName: "系统", icon: Activity, tone: "neutral" },
};

/** 空闲、旧归档和未知来源都使用系统标志 */
export function timelineActor(actor: string): ActorIdentity {
  return Object.prototype.hasOwnProperty.call(actors, actor) ? actors[actor] : actors.system;
}
