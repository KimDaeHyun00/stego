import { useGT } from "gt-react";
import { CheckIcon, PencilIcon } from "lucide-react";

import { BotAvatar } from "./BotAvatar";

/** The bot's face where it can be changed. Pressing it opens the characters to choose from. */
export function BotFaceButton({
  hue,
  open,
  editable = true,
  still = false,
  className,
  onToggle,
}: {
  readonly hue: number;
  readonly open: boolean;
  readonly editable?: boolean;
  readonly still?: boolean;
  readonly className: string;
  readonly onToggle: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-label={gt`Change bot character`}
      aria-expanded={open}
      disabled={!editable}
      onClick={onToggle}
      className="group/face relative flex shrink-0 cursor-pointer rounded-2xl p-1 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-default"
    >
      <span
        key={hue}
        className="flex origin-bottom transition-[scale] duration-450 ease-spring-pop motion-safe:animate-hop motion-safe:group-enabled/face:group-hover/face:scale-105 motion-reduce:transition-none"
      >
        <BotAvatar hue={hue} still={still} large className={className} />
      </span>
      {editable ? (
        <span
          aria-hidden
          className="absolute -end-0.5 bottom-0.5 flex size-6 items-center justify-center dropdown-glass rounded-full text-muted-foreground transition-colors group-hover/face:text-foreground motion-reduce:transition-none [&>svg]:size-3"
        >
          {open ? <CheckIcon /> : <PencilIcon />}
        </span>
      ) : null}
    </button>
  );
}
