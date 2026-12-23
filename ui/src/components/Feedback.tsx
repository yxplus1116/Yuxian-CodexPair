import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { AlertCircle, Check, CheckCircle2, Copy, LoaderCircle, X, type LucideIcon } from "lucide-react";
import { Button, type ButtonProps } from "@/components/ui/button";
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import {
  ToastClose, ToastContent, ToastDescription, ToastPortal, ToastProvider, ToastRoot, ToastViewport,
  createToastManager, useToastManager,
} from "@/components/ui/toast";
import { cn } from "@/lib/utils";

/** 统一反馈出口，异步操作完成后才提示成功 */
export type Notify = (text: string, error?: boolean, manualCopy?: string) => void;
export const Feedback = createContext<Notify>(() => {});

/** 无剪贴板权限时保留完整内容，直到用户手动关闭 */
export interface Message {
  text: string;
  error: boolean;
  manualCopy?: string;
}

/** 短反馈交由 Base UI Toast 堆叠与自动消失，复制失败时可直接选取原文 */
export function Toast({ text, error, manualCopy, close }: Message & { close: () => void }): JSX.Element {
  if (manualCopy !== undefined) return <Dialog open onOpenChange={open => { if (!open) close(); }}>
    <DialogContent showCloseButton={false} className="max-w-md">
      <DialogHeader className="pr-0"><DialogTitle>{text}</DialogTitle></DialogHeader>
      <Textarea readOnly autoFocus rows={5} aria-label="手动复制内容" value={manualCopy}
        className="max-h-[50dvh] resize-y font-mono" onFocus={event => event.target.select()} />
      <DialogFooter>
        <DialogClose render={<Button size="sm" />} aria-label="关闭复制提示">关闭</DialogClose>
      </DialogFooter>
    </DialogContent>
  </Dialog>;

  const Icon = error ? AlertCircle : CheckCircle2;
  return <div role={error ? "alert" : "status"} data-tone={error ? "red" : "green"}
    className={cn(
      "fixed bottom-5 left-1/2 z-[80] flex w-max max-w-[calc(100%-2rem)] -translate-x-1/2 items-center gap-2",
      "rounded-lg border border-border bg-popover px-3 py-2 text-xs text-popover-foreground shadow-lg",
    )}>
    <Icon aria-hidden="true" className="text-[var(--accent-text)]" />{text}
  </div>;
}

/** 渲染由 Base UI ToastManager 托管的短提示堆叠 */
function FeedbackToastList(): JSX.Element {
  const { toasts } = useToastManager();
  return <ToastPortal>
    <ToastViewport aria-label="操作反馈">
      {toasts.map(toast => {
        const error = toast.type === "error";
        const Icon = error ? AlertCircle : CheckCircle2;
        return <ToastRoot key={toast.id} toast={toast} data-tone={error ? "red" : "green"}
          className={error ? "border-[var(--line)]" : undefined}>
          <ToastContent>
            <Icon aria-hidden="true" className="size-4 shrink-0 text-[var(--accent-text)]" />
            <ToastDescription>{toast.description ?? toast.title}</ToastDescription>
          </ToastContent>
          <ToastClose aria-label="关闭提示">
            <X aria-hidden="true" className="size-3.5" />
          </ToastClose>
        </ToastRoot>;
      })}
    </ToastViewport>
  </ToastPortal>;
}

/** 在应用顶层挂载稳定通知管理器与手动复制降级弹窗，避免 Toast 变更导致宿主轮询重建 */
export function FeedbackProvider({ children }: { children: ReactNode }): JSX.Element {
  const toastManager = useMemo(() => createToastManager(), []);
  const [manual, setManual] = useState<Message>();
  const notify = useCallback<Notify>((text, error = false, manualCopy) => {
    if (manualCopy !== undefined) {
      setManual({ text, error, manualCopy });
      return;
    }
    toastManager.add({
      description: text,
      type: error ? "error" : "success",
      priority: error ? "high" : "low",
      timeout: error ? 4000 : 2300,
    });
  }, [toastManager]);

  return <ToastProvider toastManager={toastManager} timeout={2300} limit={3}>
    <Feedback.Provider value={notify}>
      {children}
      <FeedbackToastList />
      {manual && <Toast {...manual} close={() => setManual(undefined)} />}
    </Feedback.Provider>
  </ToastProvider>;
}

/** 受限 iframe 可尝试选区复制，完成后立即恢复原控件焦点 */
function copySelection(text: string): boolean {
  const focus = document.activeElement;
  const area = document.createElement("textarea");
  area.className = "copy-buffer";
  area.value = text;
  area.readOnly = true;
  try {
    document.body.appendChild(area);
    area.focus({ preventScroll: true });
    area.select();
    return document.execCommand("copy");
  } catch {
    return false;
  } finally {
    area.remove();
    if (focus instanceof HTMLElement) focus.focus({ preventScroll: true });
  }
}

/** 两种自动复制方式均失败后才显示手动选择框 */
export async function copyText(text: string, success: string, notify: Notify): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    if (!copySelection(text)) {
      notify("剪贴板不可用，请手动复制", true, text);
      return false;
    }
  }
  notify(success);
  return true;
}

/** 忙碌、失败与重试共用就地提示 */
export function Notice({ error, loading, retry }: { error?: string; loading?: string; retry?: () => void }): JSX.Element {
  return <div className="empty" role={error ? "alert" : "status"}>
    {error ? <AlertCircle strokeWidth={1.75} /> : <LoaderCircle strokeWidth={1.75} className="spin" />}
    {error || loading}
    {retry && <Button variant="outline" size="sm" onClick={retry}>重试</Button>}
  </div>;
}

/** 复制内容和按钮展示文本分离，短会话号也能复制完整值 */
interface CopyProps {
  text: string;
  label: string;
  icon?: LucideIcon;
  children?: ReactNode;
  className?: string;
  variant?: ButtonProps["variant"];
}

/** 在宿主禁用剪贴板时如实反馈，离开面板后释放反馈定时器 */
export function CopyButton({ text, label, children, className, variant, icon = Copy }: CopyProps): JSX.Element {
  const notify = useContext(Feedback);
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = window.setTimeout(() => setCopied(false), 1600);
    return () => window.clearTimeout(timer);
  }, [copied]);

  const Icon = copied ? Check : icon;
  const title = `复制${label}`;
  const hasLabel = children != null;
  return <Button variant={variant ?? (hasLabel ? "outline" : "ghost")} size={hasLabel ? "sm" : "icon-sm"}
    className={className} title={title} aria-label={title} disabled={!text}
    onClick={() => void copyText(text, `已复制${label}`, notify).then(setCopied)}>
    {children}<Icon aria-hidden="true" className={hasLabel ? "size-3.5" : undefined} />
  </Button>;
}

/** 会话短码仅作识别，完整 ID 可从提示中核对 */
export function SessionButton({ id }: { id: string }): JSX.Element {
  return <CopyButton className="h-6 gap-1 px-1.5" text={id} label="session_id">
    <span className="font-mono" title={id}>{id.slice(0, 8)}</span>
  </CopyButton>;
}
