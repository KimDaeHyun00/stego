import { cn } from "../../lib/utils";
import type { ThemeColors } from "../../themePalette";

export type ThemeWireframePane = {
  colors: ThemeColors;
};

function ink(color: string, weight: number): string {
  return `color-mix(in oklab, ${color} ${weight}%, transparent)`;
}

function ThemeWireframePane({
  colors,
  detailed,
}: ThemeWireframePane & {
  detailed: boolean;
}) {
  const mainRight = detailed ? "23%" : "0%";
  return (
    <span className="absolute inset-0">
      <span className="absolute inset-0" style={{ backgroundColor: colors.canvas }} />

      <span
        className="absolute inset-y-0 left-0 w-[24%]"
        style={{
          backgroundColor: colors.sidebar,
          boxShadow: `inset -1px 0 0 ${colors.sidebarBorder}`,
        }}
      >
        <span className="absolute left-[9%] right-[12%] top-[6%] flex h-[8%] items-center gap-px">
          <span
            className="block aspect-square h-full rounded-sm"
            style={{ backgroundColor: colors.accent }}
          />
          <span
            className="block h-[28%] flex-1 rounded-full"
            style={{ backgroundColor: ink(colors.sidebarForeground, 72) }}
          />
        </span>
        <span
          className="absolute left-[9%] right-[12%] top-[18%] h-[9%] rounded-md"
          style={{
            backgroundColor: colors.sidebarControlSurface,
            boxShadow: `inset 0 0 0 1px ${ink(colors.sidebarBorder, 78)}`,
          }}
        />
        <span
          className="absolute left-[6%] right-[7%] top-[32%] flex h-[10%] items-center rounded-md"
          style={{
            backgroundColor: colors.sidebarRowSelected,
            boxShadow: `inset 0 0 0 1px ${ink(colors.sidebarBorder, 72)}`,
          }}
        >
          <span
            className="ml-[7%] block aspect-square h-[34%] rounded-full"
            style={{ backgroundColor: colors.accent }}
          />
          <span
            className="ml-[7%] block h-[24%] w-[48%] rounded-full"
            style={{ backgroundColor: ink(colors.sidebarForeground, 82) }}
          />
        </span>
        {[46, 58, 70].map((top, index) => (
          <span
            className="absolute left-[6%] right-[7%] flex h-[9%] items-center rounded-md"
            key={top}
            style={{ top: `${top}%` }}
          >
            <span
              className="ml-[7%] block aspect-square h-[32%] rounded-full"
              style={{ backgroundColor: ink(colors.sidebarMutedForeground, 58 - index * 8) }}
            />
            <span
              className="ml-[7%] block h-[23%] rounded-full"
              style={{
                backgroundColor: ink(colors.sidebarMutedForeground, 54 - index * 7),
                width: `${52 - index * 8}%`,
              }}
            />
          </span>
        ))}
      </span>

      <span
        className="absolute inset-y-0"
        style={{ left: "24%", right: mainRight, backgroundColor: colors.canvas }}
      >
        <span
          className="absolute inset-x-0 top-0 h-[14%]"
          style={{
            backgroundColor: colors.toolbar,
            boxShadow: `inset 0 -1px 0 ${colors.toolbarBorder}`,
          }}
        >
          <span
            className="absolute left-[6%] top-1/2 h-[22%] w-[24%] -translate-y-1/2 rounded-full"
            style={{ backgroundColor: ink(colors.toolbarForeground, 76) }}
          />
          <span className="absolute right-[5%] top-1/2 flex h-[42%] -translate-y-1/2 items-center gap-0.5">
            {[0, 1].map((item) => (
              <span
                className="block aspect-square h-full rounded-full"
                key={item}
                style={{ backgroundColor: ink(colors.toolbarForeground, item === 0 ? 34 : 52) }}
              />
            ))}
          </span>
        </span>

        <span
          className="absolute right-[7%] top-[21%] h-[15%] w-[45%] rounded-lg rounded-br-sm"
          style={{ backgroundColor: colors.messageSurface }}
        >
          <span
            className="absolute left-[10%] right-[18%] top-[27%] h-[15%] rounded-full"
            style={{ backgroundColor: ink(colors.messageForeground, 66) }}
          />
          <span
            className="absolute left-[10%] top-[55%] h-[15%] w-[42%] rounded-full"
            style={{ backgroundColor: ink(colors.messageForeground, 42) }}
          />
        </span>

        <span
          className="absolute left-[6%] top-[43%] h-[22%] w-[57%] rounded-lg rounded-bl-sm"
          style={{
            backgroundColor: colors.surface,
            boxShadow: `inset 0 0 0 1px ${ink(colors.border, 86)}`,
          }}
        >
          <span
            className="absolute left-[9%] right-[15%] top-[21%] h-[11%] rounded-full"
            style={{ backgroundColor: ink(colors.text, 68) }}
          />
          <span
            className="absolute left-[9%] right-[28%] top-[43%] h-[11%] rounded-full"
            style={{ backgroundColor: ink(colors.textMuted, 56) }}
          />
          <span
            className="absolute bottom-[15%] left-[9%] h-[18%] w-[31%] rounded-sm"
            style={{ backgroundColor: colors.accentSurface }}
          />
        </span>

        <span
          className="absolute bottom-[7%] left-[5%] right-[5%] flex h-[15%] items-center rounded-lg px-0.5"
          style={{
            backgroundColor: colors.surfaceRaised,
            boxShadow: `inset 0 0 0 1px ${colors.input}`,
          }}
        >
          <span
            className="block h-[18%] w-[38%] rounded-full"
            style={{ backgroundColor: ink(colors.placeholder, 58) }}
          />
          <span
            className="ml-auto flex aspect-square h-[62%] items-center justify-center rounded-full"
            style={{ backgroundColor: colors.messageAction }}
          >
            <span
              className="block h-[18%] w-[34%] rounded-full"
              style={{ backgroundColor: colors.messageActionForeground }}
            />
          </span>
        </span>
      </span>

      {detailed ? (
        <span
          className="absolute inset-y-0 right-0 w-[23%]"
          style={{
            backgroundColor: colors.surfaceRaised,
            boxShadow: `inset 1px 0 0 ${colors.border}`,
          }}
        >
          <span
            className="absolute left-[12%] right-[14%] top-[8%] h-[4%] rounded-full"
            style={{ backgroundColor: ink(colors.text, 62) }}
          />
          {[0, 1, 2].map((row) => (
            <span
              className="absolute left-[9%] right-[9%] flex h-[13%] items-center rounded-md"
              key={row}
              style={{
                top: `${18 + row * 17}%`,
                backgroundColor: row === 0 ? colors.accentSurface : "transparent",
              }}
            >
              <span
                className="ml-[8%] block aspect-square h-[32%] rounded-full"
                style={{
                  backgroundColor:
                    row === 0 ? colors.accent : row === 1 ? colors.warning : colors.error,
                }}
              />
              <span
                className="ml-[8%] block h-[20%] rounded-full"
                style={{
                  backgroundColor: ink(row === 0 ? colors.text : colors.textMuted, 58),
                  width: `${48 - row * 7}%`,
                }}
              />
            </span>
          ))}
          <span
            className="absolute bottom-[10%] left-[9%] right-[9%] h-[22%] rounded-md"
            style={{
              backgroundColor: colors.codeBackground,
              boxShadow: `inset 0 0 0 1px ${ink(colors.border, 72)}`,
            }}
          >
            {[0, 1, 2].map((line) => (
              <span
                className="absolute left-[10%] h-[8%] rounded-full"
                key={line}
                style={{
                  top: `${20 + line * 24}%`,
                  width: `${56 - line * 12}%`,
                  backgroundColor: ink(colors.codeForeground, line === 1 ? 44 : 64),
                }}
              />
            ))}
          </span>
        </span>
      ) : null}
    </span>
  );
}

export function ThemeWireframe({
  className,
  detailed = false,
  panes,
}: {
  className?: string;
  detailed?: boolean;
  panes: ReadonlyArray<ThemeWireframePane>;
}) {
  const [firstPane, secondPane] = panes;
  return (
    <span
      aria-hidden
      className={cn(
        "relative block w-full overflow-hidden rounded-lg border border-border/60 bg-muted",
        className,
      )}
      data-theme-wireframe
    >
      {firstPane === undefined ? null : secondPane === undefined ? (
        <ThemeWireframePane colors={firstPane.colors} detailed={detailed} />
      ) : (
        <span className="flex h-full">
          <span
            className="relative min-w-0 flex-1"
            style={{ boxShadow: `inset -1px 0 0 ${firstPane.colors.border}` }}
          >
            <ThemeWireframePane colors={firstPane.colors} detailed={detailed} />
          </span>
          <span className="relative min-w-0 flex-1">
            <ThemeWireframePane colors={secondPane.colors} detailed={detailed} />
          </span>
        </span>
      )}
    </span>
  );
}
