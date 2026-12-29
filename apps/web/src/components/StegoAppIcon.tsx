// The production icon, as GitHub shows the Stego app, whatever this build's channel.
import appIconUrl from "../../../../assets/prod/stego-black-web-apple-touch-180.png";

export function StegoAppIcon(props: { readonly className?: string }) {
  return <img src={appIconUrl} alt="" className={props.className} />;
}
