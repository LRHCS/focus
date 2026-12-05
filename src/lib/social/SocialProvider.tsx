/**
 * Account and sync around the whole main window. Signing in is optional
 * (Settings → Account): signed out, Focus is the offline app; signed in, it
 * also syncs with your other PCs and can block while another one focuses.
 * SocialSync finishes browser sign-ins, so it runs while signed out too.
 */
import type { ReactNode } from "react";
import { AccountProvider } from "./account";
import SocialSync from "./Sync";

export default function SocialProvider({ children, onOpenNotion }: { children: ReactNode; onOpenNotion: () => void }) {
  return (
    <AccountProvider>
      <SocialSync onOpenNotion={onOpenNotion} />
      {children}
    </AccountProvider>
  );
}
