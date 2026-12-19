import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { AlertCircle, Check, CheckCircle2, Copy, LoaderCircle, X } from "lucide-react";

/** 统一反馈出口，异步操作完成后才提示成功 */
export type Notify = (text: string, error?: boolean, manualCopy?: string) => void;
export const Feedback = createContext<Notify>(() => {});

/** 无剪贴板权限时保留完整内容，直到用户手动关闭 */
export interface Message {
  text: string;
  error: boolean;
  manualCopy?: string;
}

/** 短反馈不触发看板数据重取，复制失败时可直接选取原文 */
export function Toast({ text, error, manualCopy, close }: Message & { close: () => void }): JSX.Element {
  const Icon = error ? AlertCircle : CheckCircle2;
  return <div className="toast feedback" role={error ? "alert" : "status"} data-tone={error ? "red" : "green"}>
    <div className="row">
      <Icon strokeWidth={1.75} />{text}
      {manualCopy && <button className="icon" aria-label="关闭复制提示" onClick={close}><X strokeWidth={1.75} /></button>}
    </div>
    {manualCopy && <textarea className="manual-copy" readOnly aria-label="手动复制内容" value={manualCopy}
      onFocus={event => event.target.select()} onKeyDown={event => { if (event.key === "Escape") close(); }} />}
  </div>;
}

/** 宿主剪贴板可能受限，成功后才切换完成图标 */
export async function copyText(text: string, success: string, notify: Notify): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    notify(success);
    return true;
  } catch {
    notify("剪贴板不可用，请手动复制", true, text);
    return false;
  }
}

/** 忙碌、失败与重试共用就地提示 */
export function Notice({ error, loading, retry }: { error?: string; loading?: string; retry?: () => void }): JSX.Element {
  return <div className="empty" role={error ? "alert" : "status"}>
    {error ? <AlertCircle strokeWidth={1.75} /> : <LoaderCircle strokeWidth={1.75} className="spin" />}
    {error || loading}
    {retry && <button className="action" onClick={retry}>重试</button>}
  </div>;
}

/** 复制内容和按钮展示文本分离，短会话号也能复制完整值 */
interface CopyProps {
  text: string;
  label: string;
  children?: ReactNode;
  className?: string;
}

/** 在宿主禁用剪贴板时如实反馈，离开面板后释放反馈定时器 */
export function CopyButton({ text, label, children, className = "icon" }: CopyProps): JSX.Element {
  const notify = useContext(Feedback);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const Icon = copied ? Check : Copy;
  const title = `复制${label}`;
  return <button className={className} title={title} aria-label={title} disabled={!text}
    onClick={() => void copyText(text, `已复制${label}`, notify).then(setCopied)}>
    {children}<Icon strokeWidth={1.75} />
  </button>;
}

/** 会话短码仅作识别，完整 ID 可从提示中核对 */
export function SessionButton({ id }: { id: string }): JSX.Element {
  return <CopyButton className="action session mono" text={id} label="session_id">
    <span title={id}>{id.slice(0, 8)}</span>
  </CopyButton>;
}
