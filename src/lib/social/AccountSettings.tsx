/** Settings → Account: sign in, or (signed in) sync status, the block option and sign out. */
import { LogOut } from "lucide-react";
import { Button, Row, Rows, Section, Switch, useConfirm } from "../../components/ui";
import { useSetting } from "../settings";
import { useAccount } from "./account";
import { auth } from "./api";
import { lastSync } from "./deviceSync";
import { SignInSection } from "./Login";

export default function AccountSettings() {
  const { session } = useAccount();
  const confirm = useConfirm();
  const blockWithOthers = useSetting("block_with_other_pcs", false);
  if (session === undefined) return null; // still loading
  if (!session) return <SignInSection />;

  const signOut = async () => {
    if (await confirm({ title: "Sign out?", message: "Syncing with your other PCs stops until you sign in again. Everything on this PC stays.", confirmLabel: "Sign out", danger: false }))
      auth.signOut();
  };

  const sync = lastSync();
  const status = !sync
    ? "Not synced yet."
    : sync.error
      ? `Last sync failed: ${sync.error}`
      : `Last synced ${new Date(sync.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`;

  return (
    <Section
      title="Account"
      description={`Signed in as ${session.user.email ?? "you"}. Sessions, tasks, rules, settings and your expedition sync with your other PCs; which apps and sites you used stays on each PC. ${status}`}
    >
      <Rows>
        <Row
          label="Block on this PC while another one focuses"
          hint="When a focus block runs on another PC signed in to this account, distraction apps and sites are blocked here too (within about 20 s), and opening one makes your climber fall. This PC tracks nothing and starts no session. Only for this PC."
          error={blockWithOthers.error}
        >
          <Switch checked={blockWithOthers.value} onChange={blockWithOthers.save} label="Block on this PC while another one focuses" />
        </Row>
      </Rows>
      <Button variant="ghost" icon={LogOut} onClick={signOut} className="mt-6">
        Sign out
      </Button>
    </Section>
  );
}
