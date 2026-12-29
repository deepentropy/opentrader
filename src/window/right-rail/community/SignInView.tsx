/*
 * The sign-in view of the Community panel: opened when an action needs an account, it goes back to where the member
 * was.
 */
import { SignInBox } from "../../../community-shared/parts";
import { Icon } from "../../../components/Icon";
import { IconButton } from "../../../components/IconButton";

export function SignInView(props: {
  /** The ways to sign in the server offers; null until known. */
  providers: string[] | null;
  error: string | null;
  onError: (text: string | null) => void;
  onBack: () => void;
  onSignedIn: () => void;
}) {
  return (
    <div class="cm-post-view">
      <div class="cm-subheader">
        <IconButton aria-label="Back" onClick={props.onBack}><Icon name="community-back" size={28} class="ot-flip-rtl" /></IconButton>
      </div>
      <div class="cm-scroll">
        <SignInBox providers={props.providers} error={props.error} onError={props.onError} onSignedIn={props.onSignedIn} />
      </div>
    </div>
  );
}
