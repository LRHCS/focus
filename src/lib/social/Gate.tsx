/**
 * Focus Social: the main window shows the login screen until you're signed in;
 * then the app. Also runs the background sync (which finishes browser
 * sign-ins, so it runs while signed out too).
 * The timer, mini window and tracking keep working underneath either way.
 */
import type { ReactNode } from "react";
import { AccountProvider, useAccount } from "./account";
import { LoginScreen } from "./Login";
import SocialSync from "./Sync";

type Props = { children: ReactNode; titleBar: ReactNode; onOpenNotion: () => void };

export default function SocialGate(props: Props) {
  return (
    <AccountProvider>
      <SocialSync onOpenNotion={props.onOpenNotion} />
      <Gate {...props} />
    </AccountProvider>
  );
}

function Gate({ children, titleBar }: Props) {
  const { session } = useAccount();
  if (session) return <>{children}</>;
  return (
    <div className="flex h-full flex-col">
      {titleBar}
      {/* Still loading: keep the window empty rather than flashing the login. */}
      {session === undefined ? <div className="flex-1" /> : <LoginScreen />}
    </div>
  );
}
