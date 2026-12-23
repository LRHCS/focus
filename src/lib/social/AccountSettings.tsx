/** Settings → Account: sign in, or (signed in) sync status, the block option and sign out. */
import { emit } from "@tauri-apps/api/event";
import { LogOut } from "lucide-react";
import { Button, Row, Rows, Section, Switch, useConfirm } from "../../components/ui";
import { useSetting } from "../settings";
import { useAccount } from "./account";
import { auth } from "./api";
import { lastSync } from "./deviceSync";
import { sharingError } from "./liveSession";
import { SignInSection } from "./Login";

export default function AccountSettings() {
  const { session } = useAccount();
  const confirm = useConfirm();
  const blockWithOthers = useSetting("block_with_other_pcs", false);
  // Not chosen yet: on where the older option below is on (liveSession.ts `joins`).
  const join = useSetting<boolean | null>("join_other_pcs", null);
  const joins = join.value ?? blockWithOthers.value;
  if (session === undefined) return null; // still loading
  if (!session) return <SignInSection />;

  const signOut = async () => {
    if (await confirm({ title: "Sign out?", message: "Syncing with your other PCs stops until you sign in again. Everything on this PC stays.", confirmLabel: "Sign out", danger: false }))
      auth.signOut();
  };

  /** Save an option and act on it right away. */
  const set = (option: { save: (v: boolean) => Promise<void> }) => (on: boolean) => option.save(on).then(() => emit("sharing-changed"));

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
          label="Join focus from my other PCs"
          hint="When you start an expedition on another PC signed in to this account, this one joins within seconds. Pause, skip, start and end work from either PC, for both. History counts it once, with the score from the PC you used most. Only for this PC: turn it on for the others there."
          error={join.error ?? sharingError()}
        >
          <Switch checked={joins} onChange={set(join)} label="Join focus from my other PCs" />
        </Row>
        {!joins && (
          <Row
            label="Block on this PC while another one focuses"
            hint="Without joining: when a focus block runs on another PC, distraction apps and sites are blocked here too, and opening one makes your climber fall. This PC tracks nothing and starts no session. Only for this PC."
            error={blockWithOthers.error}
          >
            <Switch checked={blockWithOthers.value} onChange={set(blockWithOthers)} label="Block on this PC while another one focuses" />
          </Row>
        )}
      </Rows>
      <Button variant="ghost" icon={LogOut} onClick={signOut} className="mt-6">
        Sign out
      </Button>
    </Section>
  );
}
