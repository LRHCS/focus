/** Focus Social: Settings → Account (who's signed in, sign out). */
import { LogOut } from "lucide-react";
import { Button, Section, useConfirm } from "../../components/ui";
import { useAccount } from "./account";
import { auth } from "./api";

export default function AccountSettings() {
  const { session } = useAccount();
  const confirm = useConfirm();
  if (!session) return null;

  const signOut = async () => {
    if (await confirm({ title: "Sign out?", message: "The app shows the sign-in screen until you sign in again. Your sessions on this PC stay.", confirmLabel: "Sign out", danger: false }))
      auth.signOut();
  };

  return (
    <Section title="Account" description={`Signed in as ${session.user.email ?? "you"}.`}>
      <Button variant="ghost" icon={LogOut} onClick={signOut}>
        Sign out
      </Button>
    </Section>
  );
}
