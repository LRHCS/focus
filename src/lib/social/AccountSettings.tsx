/** Focus Social: Settings → Account (username, display name, sign out). */
import { useState } from "react";
import { LogOut } from "lucide-react";
import { Button, Section, TextInput, useConfirm } from "../../components/ui";
import { useAccount } from "./account";
import { auth, social } from "./api";
import { UsernameField } from "./Login";

export default function AccountSettings() {
  const { session, profile, setProfile } = useAccount();
  const confirm = useConfirm();
  const [username, setUsername] = useState(profile?.username ?? "");
  const [available, setAvailable] = useState(false);
  const [name, setName] = useState(profile?.display_name ?? "");
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  if (!session || !profile) return null;

  const changed = username !== profile.username || (name.trim() || null) !== profile.display_name;
  const save = async () => {
    try {
      const display_name = name.trim() || null;
      await social.updateProfile(profile.id, { username, display_name });
      setProfile({ ...profile, username, display_name });
      setMessage({ error: false, text: "Saved." });
    } catch (e) {
      setMessage({ error: true, text: /duplicate|unique/i.test(String(e)) ? `@${username} was just taken. Pick another.` : String(e) });
    }
  };
  const signOut = async () => {
    if (await confirm({ title: "Sign out?", message: "The app shows the sign-in screen until you sign in again. Your sessions on this PC stay.", confirmLabel: "Sign out", danger: false }))
      auth.signOut();
  };

  return (
    <Section title="Account" description={`Signed in as ${session.user.email ?? "you"}. Friends add you by your username; changing it keeps your friends.`}>
      <div className="flex max-w-sm flex-col gap-4">
        <UsernameField value={username} onChange={setUsername} onAvailable={setAvailable} current={profile.username} />
        <label className="block">
          <span className="label">Display name</span>
          <TextInput className="mt-2" value={name} maxLength={40} onChange={(e) => setName(e.target.value)} placeholder={profile.username} />
        </label>
        {message && <p className={`text-[13px] ${message.error ? "text-danger" : "text-muted"}`}>{message.text}</p>}
        <div className="flex gap-2">
          <Button variant="primary" disabled={!changed || !available} onClick={save}>
            Save
          </Button>
          <Button variant="ghost" icon={LogOut} onClick={signOut}>
            Sign out
          </Button>
        </div>
      </div>
    </Section>
  );
}
