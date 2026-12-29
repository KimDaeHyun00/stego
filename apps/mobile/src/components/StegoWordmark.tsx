import type { ColorValue } from "react-native";
import Svg, { Path } from "react-native-svg";
import { withUniwind } from "uniwind";

const ThemedPath = withUniwind(Path);

const STEGO_MARK_PATH =
  "M11 3h1v1h-1ZM10 4h3v1h-3ZM7 5h1v1h-1ZM10 5h3v1h-3ZM15 5h1v1h-1ZM6 6h3v1h-3ZM10 6h3v1h-3ZM14 6h3v1h-3ZM6 7h3v1h-3ZM10 7h3v1h-3ZM14 7h3v1h-3ZM7 8h9v1h-9ZM17 8h3v1h-3ZM6 9h16v1h-16ZM4 10h16v1h-16ZM21 10h2v1h-2ZM2 11h20v1h-20ZM0 12h16v1h-16ZM17 12h3v1h-3ZM2 13h4v1h-4ZM7 13h8v1h-8ZM3 14h3v1h-3ZM7 14h2v1h-2ZM13 14h2v1h-2ZM7 15h2v1h-2ZM13 15h2v1h-2ZM7 16h2v1h-2ZM13 16h2v1h-2ZM7 17h2v1h-2ZM13 17h2v1h-2ZM7 18h2v1h-2ZM13 18h2v1h-2ZM6 19h4v1h-4ZM12 19h4v1h-4Z";

export function StegoWordmark(props: {
  readonly height: number;
  readonly color?: ColorValue;
  readonly colorClassName?: string;
}) {
  const aspectRatio = 1;
  return (
    <Svg
      accessibilityLabel="Stego"
      height={props.height}
      width={props.height * aspectRatio}
      viewBox="0 0 24 24"
    >
      <ThemedPath
        d={STEGO_MARK_PATH}
        color={props.color}
        colorClassName={props.colorClassName}
        fill="currentColor"
      />
    </Svg>
  );
}
