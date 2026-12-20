import type { SVGProps } from "react";

type MarketplaceGlyphProps = SVGProps<SVGSVGElement>;

export function NotionGlyph(props: MarketplaceGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <rect x="4.5" y="4.5" width="15" height="15" rx="2.5" />
      <path d="M9 16V8l6 8V8" />
    </svg>
  );
}

export function SlackGlyph(props: MarketplaceGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      {...props}
    >
      <path d="M9.2 4.8 7.8 19.2" />
      <path d="M16.2 4.8 14.8 19.2" />
      <path d="M4.8 9.2h14.4" />
      <path d="M4 14.8h14.4" />
    </svg>
  );
}

export function DriveGlyph(props: MarketplaceGlyphProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      {...props}
    >
      <path d="M12 5.25 20.25 18.75H3.75z" />
      <path d="M12 5.25v6" />
      <path d="M12 11.25 6.1 18.75" />
      <path d="m12 11.25 5.9 7.5" />
    </svg>
  );
}
