import { useGT } from "gt-react";
import { CheckIcon } from "lucide-react";
import type { ComponentProps, ReactNode } from "react";

import { cn } from "../../lib/utils";
import { AnimatedHeight } from "../AnimatedHeight";
import { DialogPopup, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from "./dialog";
import { ScrollArea } from "./scroll-area";

export function WizardPopup({
  children,
  size = "default",
  ...props
}: Omit<ComponentProps<typeof DialogPopup>, "className" | "style"> & {
  readonly size?: "default" | "wide";
}) {
  return (
    <DialogPopup {...props} className={size === "wide" ? "max-w-3xl" : "max-w-xl"}>
      <div className="flex min-h-0 flex-col overflow-x-clip">{children}</div>
    </DialogPopup>
  );
}

export function WizardHeader({
  title,
  description,
  identity,
  children,
}: {
  readonly title: ReactNode;
  readonly description?: ReactNode;
  readonly identity?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <DialogHeader>
      <DialogTitle className={identity ? "sr-only" : undefined}>{title}</DialogTitle>
      {identity}
      {description ? <DialogDescription>{description}</DialogDescription> : null}
      {children}
    </DialogHeader>
  );
}

export function WizardFooter({
  children,
  leading,
}: {
  readonly children: ReactNode;
  readonly leading?: ReactNode;
}) {
  return (
    <DialogFooter className={leading ? "sm:justify-between" : undefined}>
      {leading}
      {leading ? (
        <div className="flex flex-col-reverse gap-2 sm:flex-row">{children}</div>
      ) : (
        children
      )}
    </DialogFooter>
  );
}

/** Where a setup stands: a bar per step that fills when it is reached, with its name under it. */
export function WizardSteps({
  steps,
  currentStep,
  summaries,
  showSummaries = false,
  onStepChange,
  isStepDisabled,
}: {
  readonly steps: readonly string[];
  readonly currentStep: number;
  readonly summaries?: readonly (string | null)[];
  readonly showSummaries?: boolean;
  readonly isStepDisabled?: (step: number) => boolean;
  readonly onStepChange?: (step: number) => void;
}) {
  const gt = useGT();
  const Step = onStepChange ? "button" : "div";
  return (
    <ol
      className="grid auto-cols-fr grid-flow-col gap-2 pt-2.5"
      role="list"
      aria-label={gt`Setup progress`}
    >
      {steps.map((step, index) => (
        <li key={step} className="min-w-0">
          <Step
            {...(onStepChange
              ? { type: "button" as const, disabled: isStepDisabled?.(index) }
              : {})}
            className={cn(
              "relative flex w-full min-w-0 flex-col gap-2 text-left text-xs font-medium outline-none before:pointer-events-none before:absolute before:-inset-1.5 before:rounded-md focus-visible:before:ring-2 focus-visible:before:ring-inset focus-visible:before:ring-ring",
              index === currentStep ? "text-foreground" : "text-muted-foreground",
              onStepChange &&
                "cursor-pointer enabled:hover:text-foreground disabled:cursor-default",
            )}
            aria-current={index === currentStep ? "step" : undefined}
            aria-label={
              index < currentStep && summaries?.[index]
                ? gt`${{ step }}, step ${{ number: index + 1 }}, ${{ summary: summaries[index] }}`
                : gt`${{ step }}, step ${{ number: index + 1 }}`
            }
            onClick={onStepChange ? () => onStepChange(index) : undefined}
          >
            <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-foreground/12">
              {/* Drawn as a border, which stays visible with forced colors. */}
              <span
                className={cn(
                  "block h-1 origin-left rounded-full border-2 border-foreground transition duration-300 ease-out motion-reduce:transition-none",
                  index > currentStep ? "scale-x-0" : index < currentStep && "opacity-50",
                )}
              />
            </span>
            <span className="flex min-w-0 items-center gap-1.5">
              {index < currentStep ? <CheckIcon aria-hidden className="size-3.5 shrink-0" /> : null}
              <span className="min-w-0 truncate">
                {step}
                {showSummaries && index < currentStep && summaries?.[index]
                  ? `: ${summaries[index]}`
                  : null}
              </span>
            </span>
          </Step>
        </li>
      ))}
    </ol>
  );
}

export function WizardPanel({
  children,
  holdHeight = false,
  className,
}: {
  readonly children: ReactNode;
  readonly holdHeight?: boolean;
  readonly className?: string;
}) {
  return (
    <div
      data-slot="dialog-panel"
      className="flex min-h-0 min-w-0 flex-col border-t border-border/60"
    >
      <ScrollArea>
        <div className={cn("px-6 py-5", className)}>
          <AnimatedHeight holdHeight={holdHeight}>{children}</AnimatedHeight>
        </div>
      </ScrollArea>
    </div>
  );
}
